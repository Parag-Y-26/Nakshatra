import fs from 'fs';
import os from 'os';
import path from 'path';
import { PNG } from 'pngjs';
import { computeAreaBounds, summarizeElevationArray, type TerrainGridData } from './terrain3d';

export const TERRARIUM_TILE_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
export const TERRARIUM_TILE_SIZE = 256;
export const DEFAULT_DEM_GRID_SIZE = 96;
export const MAX_DEM_GRID_SIZE = 192;
export const MIN_DEM_GRID_SIZE = 16;

const MAX_MEMORY_TILES = 128;
const tileMemoryLru = new Map<string, Float32Array>();
const inFlightTiles = new Map<string, Promise<Float32Array>>();

const DEFAULT_DISK_CACHE_DIR = path.join(os.tmpdir(), 'nakshatra-terrarium-cache');

/**
 * Decodes a single Mapzen/AWS Terrarium RGB pixel into elevation in meters ASL:
 *   elevation_m = (R * 256 + G + B / 256) - 32768
 */
export function decodeTerrariumPixel(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/**
 * Decodes a raw PNG buffer (256×256 Mapzen Terrarium tile) into a row-major Float32Array of elevations (m).
 */
export function decodeTerrariumPngBuffer(
  pngBytes: Uint8Array | Buffer
): { width: number; height: number; elevations: Float32Array } {
  const buf = Buffer.isBuffer(pngBytes) ? pngBytes : Buffer.from(pngBytes);
  const parsed = PNG.sync.read(buf);
  const { width, height, data } = parsed;
  const elevations = new Float32Array(width * height);
  for (let i = 0, p = 0; i < elevations.length; i++, p += 4) {
    elevations[i] = decodeTerrariumPixel(data[p], data[p + 1], data[p + 2]);
  }
  return { width, height, elevations };
}

/**
 * Converts geographic (lon, lat) in degrees to fractional Web Mercator Slippy Map tile coordinates at zoom `z`.
 */
export function lonLatToTileFrac(lon: number, lat: number, z: number): { x: number; y: number } {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const n = Math.pow(2, z);
  const x = ((lon + 180) / 360) * n;
  const latRad = (clampedLat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y };
}

/**
 * Ground resolution in meters per pixel at latitude `latDeg` and Web Mercator zoom `z`.
 */
export function terrariumGroundResolutionM(latDeg: number, z: number): number {
  const cosLat = Math.max(0.05, Math.cos((latDeg * Math.PI) / 180));
  return (156543.03392 * cosLat) / Math.pow(2, z);
}

export interface TerrariumTilePlan {
  zoom: number;
  groundResM: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  tiles: Array<{ z: number; x: number; y: number }>;
  tileCount: number;
}

/**
 * Computes the tile range for a bounding box at zoom `z`.
 */
export function computeTerrariumTileRange(
  bounds: { south: number; west: number; north: number; east: number },
  z: number
): TerrariumTilePlan {
  const n = Math.pow(2, z);
  const nw = lonLatToTileFrac(bounds.west, bounds.north, z);
  const se = lonLatToTileFrac(bounds.east, bounds.south, z);

  const minX = Math.max(0, Math.min(n - 1, Math.floor(nw.x)));
  const maxX = Math.max(minX, Math.min(n - 1, Math.floor(se.x)));
  const minY = Math.max(0, Math.min(n - 1, Math.floor(nw.y)));
  const maxY = Math.max(minY, Math.min(n - 1, Math.floor(se.y)));

  const tiles: Array<{ z: number; x: number; y: number }> = [];
  for (let ty = minY; ty <= maxY; ty++) {
    for (let tx = minX; tx <= maxX; tx++) {
      tiles.push({ z, x: tx, y: ty });
    }
  }

  const centerLat = (bounds.south + bounds.north) * 0.5;
  return {
    zoom: z,
    groundResM: Math.round(terrariumGroundResolutionM(centerLat, z) * 100) / 100,
    minX,
    maxX,
    minY,
    maxY,
    tiles,
    tileCount: tiles.length,
  };
}

/**
 * Selects optimal Terrarium zoom level in [12, 14] targeting <= ~30 m ground resolution
 * while keeping tile count bounded for fast p95 < 3s fetches.
 */
export function chooseTerrariumZoom(
  bounds: { south: number; west: number; north: number; east: number },
  targetResolutionM = 30,
  maxTiles = 25
): TerrariumTilePlan {
  const centerLat = (bounds.south + bounds.north) * 0.5;
  const spanLatKm = Math.abs(bounds.north - bounds.south) * 111.32;
  const spanLonKm = Math.abs(bounds.east - bounds.west) * 111.32 * Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
  const maxSpanKm = Math.max(spanLatKm, spanLonKm);

  // Prefer z=14 for compact areas (<= 2.5 km) so pixel spacing is ~9 m;
  // otherwise pick the lowest z in [12..14] achieving <= targetResolutionM (z=13 at MH latitudes = ~18 m),
  // stepping down to z=12 only if tile count exceeds maxTiles.
  let desiredZ = maxSpanKm <= 2.5 ? 14 : 13;
  for (let z = 12; z <= 14; z++) {
    if (terrariumGroundResolutionM(centerLat, z) <= targetResolutionM) {
      desiredZ = Math.max(desiredZ, z);
      break;
    }
  }

  for (let z = desiredZ; z >= 12; z--) {
    const plan = computeTerrariumTileRange(bounds, z);
    if (plan.tileCount <= maxTiles || z === 12) {
      return plan;
    }
  }
  return computeTerrariumTileRange(bounds, 12);
}

/**
 * Bilinearly samples a stitched mosaic of 256×256 Terrarium elevation tiles onto an exact
 * row-major (North->South, West->East) output grid of `rows × cols` points.
 * Pure, deterministic, zero procedural noise.
 */
export function sampleTerrariumMosaic(
  bounds: { south: number; west: number; north: number; east: number },
  rows: number,
  cols: number,
  z: number,
  tileMap: Map<string, Float32Array>,
  tileSize = TERRARIUM_TILE_SIZE
): number[] {
  const n = Math.pow(2, z);
  const maxGlobalPx = n * tileSize - 1;

  const sampleGlobalPixel = (gpx: number, gpy: number): number => {
    const cx = Math.max(0, Math.min(maxGlobalPx, gpx));
    const cy = Math.max(0, Math.min(maxGlobalPx, gpy));
    const tx = Math.floor(cx / tileSize);
    const ty = Math.floor(cy / tileSize);
    const lx = cx - tx * tileSize;
    const ly = cy - ty * tileSize;
    const raster = tileMap.get(`${z}/${tx}/${ty}`);
    if (!raster) {
      throw new Error(`Missing Terrarium tile ${z}/${tx}/${ty} in decoded mosaic`);
    }
    return raster[ly * tileSize + lx];
  };

  const out = new Array<number>(rows * cols);
  for (let r = 0; r < rows; r++) {
    const v = rows === 1 ? 0.5 : r / (rows - 1);
    const lat = bounds.north - v * (bounds.north - bounds.south);
    for (let c = 0; c < cols; c++) {
      const u = cols === 1 ? 0.5 : c / (cols - 1);
      const lon = bounds.west + u * (bounds.east - bounds.west);
      const tf = lonLatToTileFrac(lon, lat, z);

      // Pixel center convention: pixel index i covers [i, i+1), centered at i + 0.5
      const gpx = tf.x * tileSize - 0.5;
      const gpy = tf.y * tileSize - 0.5;

      const x0 = Math.floor(gpx);
      const y0 = Math.floor(gpy);
      const fx = gpx - x0;
      const fy = gpy - y0;

      const e00 = sampleGlobalPixel(x0, y0);
      const e10 = sampleGlobalPixel(x0 + 1, y0);
      const e01 = sampleGlobalPixel(x0, y0 + 1);
      const e11 = sampleGlobalPixel(x0 + 1, y0 + 1);

      const top = e00 + (e10 - e00) * fx;
      const bot = e01 + (e11 - e01) * fx;
      const elev = top + (bot - top) * fy;
      out[r * cols + c] = Math.round(elev * 100) / 100;
    }
  }
  return out;
}

function lruGetTile(key: string): Float32Array | undefined {
  const val = tileMemoryLru.get(key);
  if (val !== undefined) {
    tileMemoryLru.delete(key);
    tileMemoryLru.set(key, val);
  }
  return val;
}

function lruSetTile(key: string, raster: Float32Array): void {
  if (tileMemoryLru.has(key)) {
    tileMemoryLru.delete(key);
  }
  tileMemoryLru.set(key, raster);
  while (tileMemoryLru.size > MAX_MEMORY_TILES) {
    const oldest = tileMemoryLru.keys().next().value;
    if (oldest !== undefined) tileMemoryLru.delete(oldest);
    else break;
  }
}

export function clearTerrariumMemoryCache(): void {
  tileMemoryLru.clear();
}

function readDiskCachedTile(diskCacheDir: string, z: number, x: number, y: number): Buffer | null {
  try {
    const filePath = path.join(diskCacheDir, `${z}_${x}_${y}.png`);
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath);
    }
  } catch {
    // Ignore disk cache read errors
  }
  return null;
}

function writeDiskCachedTile(diskCacheDir: string, z: number, x: number, y: number, buf: Buffer): void {
  try {
    fs.mkdirSync(diskCacheDir, { recursive: true });
    const filePath = path.join(diskCacheDir, `${z}_${x}_${y}.png`);
    fs.writeFileSync(filePath, buf);
  } catch {
    // Ignore disk cache write errors (e.g. read-only FS)
  }
}

export interface FetchTerrariumTileOptions {
  timeoutMs?: number;
  retries?: number;
  signal?: AbortSignal;
  diskCacheDir?: string | null;
  fetchFn?: typeof fetch;
  bypassMemoryCache?: boolean;
}

export async function fetchTerrariumTile(
  z: number,
  x: number,
  y: number,
  options: FetchTerrariumTileOptions = {}
): Promise<Float32Array> {
  const key = `${z}/${x}/${y}`;
  const diskDir = options.diskCacheDir === undefined ? DEFAULT_DISK_CACHE_DIR : options.diskCacheDir;
  const useCache = !options.bypassMemoryCache && !options.fetchFn;

  if (useCache) {
    const memHit = lruGetTile(key);
    if (memHit) return memHit;

    const existingFlight = inFlightTiles.get(key);
    if (existingFlight) return existingFlight;
  }

  const run = async (): Promise<Float32Array> => {
    if (diskDir && !options.fetchFn) {
      const diskBuf = readDiskCachedTile(diskDir, z, x, y);
      if (diskBuf) {
        try {
          const decoded = decodeTerrariumPngBuffer(diskBuf);
          if (decoded.width === TERRARIUM_TILE_SIZE && decoded.height === TERRARIUM_TILE_SIZE) {
            if (useCache) lruSetTile(key, decoded.elevations);
            return decoded.elevations;
          }
        } catch {
          // Corrupted disk cache file — re-fetch below
        }
      }
    }

    const url = `${TERRARIUM_TILE_URL}/${z}/${x}/${y}.png`;
    const timeoutMs = options.timeoutMs ?? 6500;
    const retries = Math.max(0, options.retries ?? 2);
    const fetchImpl = options.fetchFn ?? fetch;

    let lastErr: Error = new Error(`Failed to fetch Terrarium tile ${key}`);

    for (let attempt = 0; attempt <= retries; attempt++) {
      if (options.signal?.aborted) {
        throw new Error(`Terrarium tile fetch aborted (${key})`);
      }

      const controller = new AbortController();
      const onExternalAbort = () => controller.abort(options.signal?.reason);
      options.signal?.addEventListener('abort', onExternalAbort, { once: true });
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const res = await fetchImpl(url, { signal: controller.signal });
        if (!res.ok) {
          throw new Error(`Terrarium tile HTTP ${res.status} for ${key}`);
        }
        const arrayBuf = await res.arrayBuffer();
        const pngBuf = Buffer.from(arrayBuf);
        const decoded = decodeTerrariumPngBuffer(pngBuf);
        if (decoded.width !== TERRARIUM_TILE_SIZE || decoded.height !== TERRARIUM_TILE_SIZE) {
          throw new Error(`Unexpected Terrarium tile dimensions ${decoded.width}x${decoded.height} for ${key}`);
        }
        if (diskDir && !options.fetchFn) {
          writeDiskCachedTile(diskDir, z, x, y, pngBuf);
        }
        if (useCache) {
          lruSetTile(key, decoded.elevations);
        }
        return decoded.elevations;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        if (options.signal?.aborted || attempt === retries) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onExternalAbort);
      }
    }

    throw lastErr;
  };

  const promise = run();
  if (useCache) {
    inFlightTiles.set(key, promise);
  }
  try {
    return await promise;
  } finally {
    if (useCache) {
      inFlightTiles.delete(key);
    }
  }
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

export interface FetchTerrariumGridParams {
  lat: number;
  lon: number;
  radiusKm?: number;
  placeName?: string;
  district?: string;
  gridSize?: number;
  explicitBounds?: { south: number; west: number; north: number; east: number } | null;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  diskCacheDir?: string | null;
  retries?: number;
  timeoutMs?: number;
}

/**
 * Fetches real AWS Mapzen Terrarium elevation tiles for the requested bounding box,
 * decodes RGB elevation PNGs, bilinearly resamples to `gridSize × gridSize` (default 96×96, max 192×192),
 * and returns physically honest DEM metrics. Throws on failure (never fabricates fallback terrain).
 */
export async function fetchTerrariumDemGrid(params: FetchTerrariumGridParams): Promise<TerrainGridData> {
  const rows = Math.max(
    MIN_DEM_GRID_SIZE,
    Math.min(MAX_DEM_GRID_SIZE, Math.round(params.gridSize ?? DEFAULT_DEM_GRID_SIZE))
  );
  const cols = rows;
  const clampedRadius = Math.max(0.2, Math.min(20, params.radiusKm ?? 4));

  const rawBounds = params.explicitBounds
    ? {
        south: Number(Math.min(params.explicitBounds.south, params.explicitBounds.north).toFixed(5)),
        north: Number(Math.max(params.explicitBounds.south, params.explicitBounds.north).toFixed(5)),
        west: Number(Math.min(params.explicitBounds.west, params.explicitBounds.east).toFixed(5)),
        east: Number(Math.max(params.explicitBounds.west, params.explicitBounds.east).toFixed(5)),
      }
    : computeAreaBounds(params.lat, params.lon, clampedRadius);

  const centerLat = Number(((rawBounds.south + rawBounds.north) * 0.5).toFixed(5));
  const centerLon = Number(((rawBounds.west + rawBounds.east) * 0.5).toFixed(5));
  const spanNsM = Math.abs(rawBounds.north - rawBounds.south) * 111320;
  const spanEwM =
    Math.abs(rawBounds.east - rawBounds.west) * 111320 * Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
  const effectiveRadiusKm = Math.max(0.2, Number((Math.max(spanNsM, spanEwM) / 2000).toFixed(3)));
  const spacingM = Math.round(((spanNsM + spanEwM) * 0.5 / Math.max(1, rows - 1)) * 10) / 10;

  const plan = chooseTerrariumZoom(rawBounds, 30, 25);

  const decodedTiles = await runWithConcurrency(plan.tiles, 6, async (tile) => {
    const raster = await fetchTerrariumTile(tile.z, tile.x, tile.y, {
      signal: params.signal,
      fetchFn: params.fetchFn,
      diskCacheDir: params.diskCacheDir,
      retries: params.retries,
      timeoutMs: params.timeoutMs,
    });
    return { key: `${tile.z}/${tile.x}/${tile.y}`, raster };
  });

  const tileMap = new Map<string, Float32Array>();
  for (const item of decodedTiles) {
    tileMap.set(item.key, item.raster);
  }

  const elevations = sampleTerrariumMosaic(rawBounds, rows, cols, plan.zoom, tileMap);
  const stats = summarizeElevationArray(elevations);

  return {
    center: {
      lat: centerLat,
      lon: centerLon,
      name: params.placeName ?? `Area (${centerLat.toFixed(4)}, ${centerLon.toFixed(4)})`,
      district: params.district ?? 'Maharashtra',
    },
    radius_km: effectiveRadiusKm,
    bounds: rawBounds,
    rows,
    cols,
    spacing_m: spacingM,
    zoom: plan.zoom,
    tile_count: plan.tileCount,
    ground_resolution_m: plan.groundResM,
    elevations_m: elevations,
    ...stats,
    source: 'terrarium',
    source_label: `AWS Terrarium DEM (z${plan.zoom}, ${plan.groundResM} m/px)`,
    stale: false,
    retrieved_at: new Date().toISOString(),
  };
}
