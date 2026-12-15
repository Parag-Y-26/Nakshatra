import type { AreaProfile, LayerId } from '../types/geo';
import { haversineKm } from './geo';
import {
  AQI_COLOR_STOPS,
  CROPS_COLOR_STOPS,
  FOREST_COLOR_STOPS,
  GROUNDWATER_COLOR_STOPS,
  MINERALS_COLOR_STOPS,
  RAINFALL_COLOR_STOPS,
  SOIL_COLOR_STOPS,
  clamp01,
  extractMarchingSquaresSegments,
  interpolateColorRamp,
  normalizeEaqi,
  sampleAqiField,
  sampleRainfallField,
  sampleRegionalScalarField,
  type ColorStop,
} from './spatialFields';

export type TerrainDrapeMode =
  | 'topographic'
  | 'satellite_relief'
  | 'aqi'
  | 'rainfall'
  | 'groundwater'
  | 'minerals'
  | 'soil'
  | 'forest'
  | 'crops';

export interface DrawnSquareBounds {
  south: number;
  west: number;
  north: number;
  east: number;
  centerLat: number;
  centerLon: number;
  spanKm: number;
}

export interface TerrainGridData {
  center: {
    lat: number;
    lon: number;
    name: string;
    district: string;
  };
  radius_km: number;
  bounds: {
    south: number;
    west: number;
    north: number;
    east: number;
  };
  rows: number;
  cols: number;
  /** Approximate grid sample spacing in meters. */
  spacing_m: number;
  /** Web Mercator zoom level used to sample Terrarium DEM tiles. */
  zoom?: number;
  /** Number of DEM tiles fetched/decoded to build this grid. */
  tile_count?: number;
  /** Native pixel ground resolution (m/px) of the source DEM tiles at grid center latitude. */
  ground_resolution_m?: number;
  /** Row-major (row 0 = North, row rows-1 = South; col 0 = West, col cols-1 = East) elevations in meters ASL. */
  elevations_m: number[];
  min_m: number;
  max_m: number;
  mean_m: number;
  relief_m: number;
  /** Canonical machine-readable DEM source identifier (e.g. 'terrarium'). */
  source: string;
  /** Human-readable DEM source description for UI display. */
  source_label?: string;
  stale: boolean;
  retrieved_at: string;
}

export interface SolidTerrainMeshData {
  /** World-space footprint width/depth (centered at 0,0 in X/Z). */
  worldSize: number;
  baseThickness: number;
  targetReliefY: number;
  exaggeration: number;
  resolution: number;
  /** Exact minimum elevation (m ASL) of `sampledElevations`. */
  sampledMinM: number;
  /** Exact maximum elevation (m ASL) of `sampledElevations`. */
  sampledMaxM: number;
  /** Exact relief span `max(1, sampledMaxM - sampledMinM)` used for Y scaling. */
  reliefSpanM: number;
  /** Top surface geometry (indexed, outward +Y normals, UV 0..1). */
  topPositions: Float32Array;
  topUvs: Float32Array;
  topIndices: Uint32Array;
  /** Geological strata skirt walls (non-indexed for crisp edge normals). */
  wallPositions: Float32Array;
  wallNormals: Float32Array;
  wallUvs: Float32Array;
  /** Bottom base cap (y = 0, outward -Y normals). */
  bottomPositions: Float32Array;
  bottomNormals: Float32Array;
  bottomUvs: Float32Array;
  /** Unified watertight triangle list (9 floats per triangle: v0, v1, v2) for STL/OBJ & volume check. */
  watertightTriangles: Float32Array;
  triangleCount: number;
  /** Resampled elevation grid in meters (resolution x resolution), zero procedural noise. */
  sampledElevations: Float32Array;
  /** Helper mapping any elevation (m) to exact world Y coordinate. */
  elevationToWorldY: (elevM: number) => number;
  /** Helper mapping world (x, z) inside [-worldSize/2, +worldSize/2] to exact surface Y. */
  groundHeightAt: (x: number, z: number) => number;
}

export interface ObjTriangleGroup {
  name: string;
  triangles: Float32Array;
}

export interface OpenScadExportBundle {
  scad: string;
  dat: string;
  scadFilename: string;
  datFilename: string;
  rows: number;
  cols: number;
  min_m: number;
  max_m: number;
  relief_m: number;
  spacing_m: number;
  modelWidthMm: number;
  plinthHeightMm: number;
}

export const HYPSOMETRIC_COLOR_STOPS: ColorStop[] = [
  { t: 0.0, r: 74, g: 132, b: 98, label: 'Valley' },
  { t: 0.22, r: 126, g: 164, b: 106, label: 'Lowland' },
  { t: 0.45, r: 196, g: 191, b: 134, label: 'Foothill' },
  { t: 0.68, r: 186, g: 139, b: 96, label: 'Escarpment' },
  { t: 0.86, r: 148, g: 108, b: 84, label: 'Ridge' },
  { t: 1.0, r: 226, g: 222, b: 214, label: 'Summit' },
];

export const SATELLITE_RELIEF_STOPS: ColorStop[] = [
  { t: 0.0, r: 47, g: 94, b: 67 },
  { t: 0.28, r: 73, g: 118, b: 74 },
  { t: 0.55, r: 124, g: 130, b: 86 },
  { t: 0.78, r: 135, g: 112, b: 88 },
  { t: 1.0, r: 176, g: 164, b: 148 },
];

export function computeAreaBounds(lat: number, lon: number, radiusKm: number) {
  const clampedRadius = Math.max(0.2, Math.min(20, radiusKm));
  const dLat = clampedRadius / 111.32;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const dLon = clampedRadius / (111.32 * cosLat);
  return {
    south: Number((lat - dLat).toFixed(5)),
    west: Number((lon - dLon).toFixed(5)),
    north: Number((lat + dLat).toFixed(5)),
    east: Number((lon + dLon).toFixed(5)),
  };
}

/**
 * Computes an exact physical square (equal km N-S and E-W) anchored at (anchorLat, anchorLon)
 * expanding toward (cursorLat, cursorLon). Clamps side length to [0.4 km, 30 km].
 */
export function computeSquareBoundsFromDrag(
  anchorLat: number,
  anchorLon: number,
  cursorLat: number,
  cursorLon: number
): DrawnSquareBounds {
  const cosLat = Math.max(0.2, Math.cos((anchorLat * Math.PI) / 180));
  const dxKm = (cursorLon - anchorLon) * 111.32 * cosLat;
  const dyKm = (cursorLat - anchorLat) * 111.32;

  const sideKm = Math.max(0.4, Math.min(30, Math.max(Math.abs(dxKm), Math.abs(dyKm))));
  const signX = dxKm >= 0 ? 1 : -1;
  const signY = dyKm >= 0 ? 1 : -1;

  const endLat = anchorLat + (signY * sideKm) / 111.32;
  const endLon = anchorLon + (signX * sideKm) / (111.32 * cosLat);

  const south = Number(Math.min(anchorLat, endLat).toFixed(5));
  const north = Number(Math.max(anchorLat, endLat).toFixed(5));
  const west = Number(Math.min(anchorLon, endLon).toFixed(5));
  const east = Number(Math.max(anchorLon, endLon).toFixed(5));

  return {
    south,
    west,
    north,
    east,
    centerLat: Number(((south + north) * 0.5).toFixed(5)),
    centerLon: Number(((west + east) * 0.5).toFixed(5)),
    spanKm: Math.round(sideKm * 100) / 100,
  };
}

/**
 * Returns true when a custom drawn square's center is > 1 km from the current profile's place
 * and therefore requires fetching its own AreaProfile via `/api/profile?q=lat,lon`.
 */
export function shouldFetchSquareProfile(
  profile: AreaProfile,
  activeSquare: DrawnSquareBounds | null
): boolean {
  if (!activeSquare) return false;
  return (
    haversineKm(
      profile.place.lat,
      profile.place.lon,
      activeSquare.centerLat,
      activeSquare.centerLon
    ) > 1.0
  );
}

/**
 * Computes a clean export filename slug using the active resolved profile's district
 * and the actual active span (activeSquare.spanKm when a drawn square is active, else radiusKm * 2).
 */
export function formatTerrainExportSlug(
  activeProfile: AreaProfile,
  activeSquare: DrawnSquareBounds | null,
  radiusKm: number
): string {
  const districtSlug = (activeProfile.place.district || 'maharashtra')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const spanKm = activeSquare ? activeSquare.spanKm : radiusKm * 2;
  const spanLabel = Number.isInteger(spanKm)
    ? `${spanKm}km`
    : `${Number(spanKm.toFixed(1))}km`.replace('.', 'p');
  if (activeSquare) {
    const latTag = activeSquare.centerLat.toFixed(2).replace('.', 'd');
    const lonTag = activeSquare.centerLon.toFixed(2).replace('.', 'd');
    return `${districtSlug}_${latTag}n_${lonTag}e_${spanLabel}`;
  }
  return `${districtSlug}_${spanLabel}`;
}

/** Formats the 3D studio header title using the resolved square center profile. */
export function formatTerrainModalTitle(
  activeProfile: AreaProfile,
  activeSquare: DrawnSquareBounds | null
): string {
  if (activeSquare) {
    const place = activeProfile.place.short_name?.trim();
    const dist = activeProfile.place.district?.trim();
    if (place && dist && !place.toLowerCase().includes(dist.toLowerCase()) && !place.startsWith('Pinned')) {
      return `${place}, ${dist} · Drawn Square`;
    }
    return `Selected Square · ${dist || place || 'Maharashtra'}`;
  }
  return `${activeProfile.place.short_name} · 3D Terrain Solid`;
}

/** Generate grid sample points directly from exact geographic bounds (North->South, West->East). */
export function buildGridSampleCoordinatesFromBounds(
  bounds: { south: number; west: number; north: number; east: number },
  rows = 96,
  cols = 96
): {
  bounds: { south: number; west: number; north: number; east: number };
  points: Array<{ lat: number; lon: number }>;
} {
  const normalized = {
    south: Number(Math.min(bounds.south, bounds.north).toFixed(5)),
    north: Number(Math.max(bounds.south, bounds.north).toFixed(5)),
    west: Number(Math.min(bounds.west, bounds.east).toFixed(5)),
    east: Number(Math.max(bounds.west, bounds.east).toFixed(5)),
  };
  const points: Array<{ lat: number; lon: number }> = [];
  for (let r = 0; r < rows; r++) {
    const v = rows === 1 ? 0.5 : r / (rows - 1);
    const pLat = normalized.north - v * (normalized.north - normalized.south);
    for (let c = 0; c < cols; c++) {
      const u = cols === 1 ? 0.5 : c / (cols - 1);
      const pLon = normalized.west + u * (normalized.east - normalized.west);
      points.push({ lat: Number(pLat.toFixed(5)), lon: Number(pLon.toFixed(5)) });
    }
  }
  return { bounds: normalized, points };
}

/** Generate grid sample points (row 0 = North -> row rows-1 = South; col 0 = West -> East). */
export function buildGridSampleCoordinates(
  lat: number,
  lon: number,
  radiusKm: number,
  rows = 96,
  cols = 96
): {
  bounds: { south: number; west: number; north: number; east: number };
  points: Array<{ lat: number; lon: number }>;
} {
  const bounds = computeAreaBounds(lat, lon, radiusKm);
  return buildGridSampleCoordinatesFromBounds(bounds, rows, cols);
}

export function summarizeElevationArray(elevations: number[]): {
  min_m: number;
  max_m: number;
  mean_m: number;
  relief_m: number;
} {
  if (elevations.length === 0) {
    return { min_m: 0, max_m: 0, mean_m: 0, relief_m: 0 };
  }
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const e of elevations) {
    if (e < min) min = e;
    if (e > max) max = e;
    sum += e;
  }
  return {
    min_m: Math.round(min * 10) / 10,
    max_m: Math.round(max * 10) / 10,
    mean_m: Math.round((sum / elevations.length) * 10) / 10,
    relief_m: Math.round((max - min) * 10) / 10,
  };
}

/** Pure bilinear elevation sampling at normalized UV (u: 0 W -> 1 E, v: 0 N -> 1 S). Zero noise, zero overshoot. */
export function sampleGridElevationUV(grid: TerrainGridData, uRaw: number, vRaw: number): number {
  const u = clamp01(uRaw);
  const v = clamp01(vRaw);
  const { rows, cols, elevations_m } = grid;
  if (rows <= 1 && cols <= 1) return elevations_m[0] ?? 0;

  const gx = u * (cols - 1);
  const gy = v * (rows - 1);
  const c0 = Math.min(cols - 2, Math.max(0, Math.floor(gx)));
  const r0 = Math.min(rows - 2, Math.max(0, Math.floor(gy)));
  const fx = gx - c0;
  const fy = gy - r0;

  const e00 = elevations_m[r0 * cols + c0] ?? 0;
  const e10 = elevations_m[r0 * cols + (c0 + 1)] ?? e00;
  const e01 = elevations_m[(r0 + 1) * cols + c0] ?? e00;
  const e11 = elevations_m[(r0 + 1) * cols + (c0 + 1)] ?? e00;

  const top = e00 + (e10 - e00) * fx;
  const bot = e01 + (e11 - e01) * fx;
  return top + (bot - top) * fy;
}

/**
 * Resamples a DEM grid to mesh resolution using pure bilinear interpolation (or exact copy when dims match).
 * Zero procedural noise is ever injected.
 */
export function upsampleElevationGrid(grid: TerrainGridData, resolution = grid.rows): Float32Array {
  const res = Math.max(8, Math.min(192, Math.round(resolution)));
  if (res === grid.rows && res === grid.cols && grid.elevations_m.length === res * res) {
    return Float32Array.from(grid.elevations_m);
  }
  const out = new Float32Array(res * res);
  for (let r = 0; r < res; r++) {
    const v = r / (res - 1);
    for (let c = 0; c < res; c++) {
      const u = c / (res - 1);
      out[r * res + c] = sampleGridElevationUV(grid, u, v);
    }
  }
  return out;
}

/**
 * Directly bilinear-samples the mesh's exact elevation array (meters ASL) at normalized UV (u: W->E, v: N->S).
 * Used by the hover probe so elevation readout matches the DEM without rounding/normalization drift.
 */
export function sampleMeshElevationAtUV(
  mesh: SolidTerrainMeshData,
  uRaw: number,
  vRaw: number
): number {
  const res = mesh.resolution;
  const elev = mesh.sampledElevations;
  const u = clamp01(uRaw);
  const v = clamp01(vRaw);
  const gx = u * (res - 1);
  const gy = v * (res - 1);
  const c0 = Math.min(res - 2, Math.max(0, Math.floor(gx)));
  const r0 = Math.min(res - 2, Math.max(0, Math.floor(gy)));
  const fx = gx - c0;
  const fy = gy - r0;

  const e00 = elev[r0 * res + c0];
  const e10 = elev[r0 * res + c0 + 1];
  const e01 = elev[(r0 + 1) * res + c0];
  const e11 = elev[(r0 + 1) * res + c0 + 1];

  const top = e00 + (e10 - e00) * fx;
  const bot = e01 + (e11 - e01) * fx;
  return top + (bot - top) * fy;
}

/**
 * Computes physically grounded central-difference hillshade attenuation in [0.65, 1.0].
 * - `dzdx = ((eRight - eLeft) / (2 * cellSizeM)) * exaggeration`
 * - `dzdy = ((eDown - eUp) / (2 * cellSizeM)) * exaggeration`
 * - Flat terrain (`dzdx = dzdy = 0`) returns exact `1.0` baseline.
 * - Steeper slopes drop monotonically toward `0.65` with zero >255 highlight clipping.
 */
export function computeHillshadeFactor(
  eLeft: number,
  eRight: number,
  eUp: number,
  eDown: number,
  cellSizeM: number,
  exaggeration: number
): number {
  const safeCell = Math.max(0.5, cellSizeM);
  const dzdx = ((eRight - eLeft) / (2 * safeCell)) * exaggeration;
  const dzdy = ((eDown - eUp) / (2 * safeCell)) * exaggeration;

  const normLen = Math.hypot(dzdx, dzdy, 1);
  const nx = -dzdx / normLen;
  const ny = -dzdy / normLen;
  const nz = 1 / normLen;

  // Raking NW sunlight (azimuth 315°, altitude ~39°)
  const lx = -0.55;
  const ly = -0.55;
  const lz = 0.62849025; // sqrt(1 - 0.55^2 - 0.55^2)
  const dotNL = nx * lx + ny * ly + nz * lz;
  const sunRel = Math.max(0, Math.min(1, dotNL / lz));

  // Combine directional NW illumination (clamped <= 1) with slope-cosine attenuation (nz = 1 on flat)
  const shade = 0.65 + 0.35 * (0.55 * sunRel + 0.45 * nz);
  return Math.max(0.65, Math.min(1.0, shade));
}

/**
 * Builds a 100% watertight solid manifold 3D terrain block (top sculpted relief +
 * 4 stratified geological cutaway walls + bottom base cap) ready for both
 * Three.js BufferGeometry rendering and 3D-printable STL / OBJ export.
 */
export function buildSolidTerrainMesh(
  grid: TerrainGridData,
  options: {
    resolution?: number;
    exaggeration?: number;
    worldSize?: number;
    baseThickness?: number;
  } = {}
): SolidTerrainMeshData {
  const defaultRes = Math.max(16, Math.min(96, grid.rows));
  const resolution = Math.max(8, Math.min(192, Math.round(options.resolution ?? defaultRes)));
  const exaggeration = Math.max(0.5, Math.min(6.0, options.exaggeration ?? 2.4));
  const worldSize = options.worldSize ?? 10;
  const baseThickness = options.baseThickness ?? 0.85;
  const half = worldSize * 0.5;

  const sampledElevations = upsampleElevationGrid(grid, resolution);

  let sMin = Infinity;
  let sMax = -Infinity;
  for (let i = 0; i < sampledElevations.length; i++) {
    const e = sampledElevations[i];
    if (e < sMin) sMin = e;
    if (e > sMax) sMax = e;
  }
  const reliefSpan = Math.max(1, sMax - sMin);
  const spanM = Math.max(500, grid.radius_km * 2 * 1000);
  const physicalReliefY = (reliefSpan / spanM) * worldSize * exaggeration;
  // True physical vertical scale for the terrain relief (clamped only against extreme spikes)
  const targetReliefY = Math.min(4.2, Math.max(0.05, physicalReliefY));

  const elevationToWorldY = (elevM: number): number =>
    baseThickness + ((elevM - sMin) / reliefSpan) * targetReliefY;

  // 1. Top Surface (indexed)
  const topVertCount = resolution * resolution;
  const topPositions = new Float32Array(topVertCount * 3);
  const topUvs = new Float32Array(topVertCount * 2);

  for (let r = 0; r < resolution; r++) {
    const v = r / (resolution - 1);
    const z = -half + v * worldSize; // North (-Z) to South (+Z)
    for (let c = 0; c < resolution; c++) {
      const u = c / (resolution - 1);
      const x = -half + u * worldSize; // West (-X) to East (+X)
      const idx = r * resolution + c;
      const y = elevationToWorldY(sampledElevations[idx]);

      topPositions[idx * 3] = x;
      topPositions[idx * 3 + 1] = y;
      topPositions[idx * 3 + 2] = z;

      topUvs[idx * 2] = u;
      topUvs[idx * 2 + 1] = 1 - v; // CanvasTexture flipY=true -> v=0 (North) maps to top of image (uv.y=1)
    }
  }

  const topTriCount = (resolution - 1) * (resolution - 1) * 2;
  const topIndices = new Uint32Array(topTriCount * 3);
  let ti = 0;
  for (let r = 0; r < resolution - 1; r++) {
    for (let c = 0; c < resolution - 1; c++) {
      const v00 = r * resolution + c;
      const v10 = (r + 1) * resolution + c;
      const v11 = (r + 1) * resolution + (c + 1);
      const v01 = r * resolution + (c + 1);

      // CCW looking from +Y -> outward normal +Y
      topIndices[ti++] = v00;
      topIndices[ti++] = v10;
      topIndices[ti++] = v11;

      topIndices[ti++] = v00;
      topIndices[ti++] = v11;
      topIndices[ti++] = v01;
    }
  }

  // 2. Four Geological Skirt Walls (non-indexed for sharp architectural corner normals)
  // Wall U spans [0..1] continuously across the 4 perimeter sides (0..0.25 South, 0.25..0.5 East, 0.5..0.75 North, 0.75..1.0 West)
  const wallQuadCount = (resolution - 1) * 4;
  const wallTriCount = wallQuadCount * 2;
  const wallPositions = new Float32Array(wallTriCount * 9);
  const wallNormals = new Float32Array(wallTriCount * 9);
  const wallUvs = new Float32Array(wallTriCount * 6);
  const maxTopY = Math.max(0.01, baseThickness + targetReliefY);

  let wp = 0;
  let wn = 0;
  let wu = 0;

  const pushWallQuad = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    nx: number,
    ny: number,
    nz: number,
    s0: number,
    s1: number
  ) => {
    const verts: Array<[number, number, number, number, number]> = [
      [ax, ay, az, s0, ay / maxTopY],
      [ax, 0, az, s0, 0],
      [bx, 0, bz, s1, 0],

      [ax, ay, az, s0, ay / maxTopY],
      [bx, 0, bz, s1, 0],
      [bx, by, bz, s1, by / maxTopY],
    ];
    for (const [vx, vy, vz, uCoord, vCoord] of verts) {
      wallPositions[wp++] = vx;
      wallPositions[wp++] = vy;
      wallPositions[wp++] = vz;
      wallNormals[wn++] = nx;
      wallNormals[wn++] = ny;
      wallNormals[wn++] = nz;
      wallUvs[wu++] = uCoord;
      wallUvs[wu++] = vCoord;
    }
  };

  const getTopVertex = (r: number, c: number): [number, number, number] => {
    const i = (r * resolution + c) * 3;
    return [topPositions[i], topPositions[i + 1], topPositions[i + 2]];
  };

  // South wall (z = +half, normal = (0, 0, +1)): u in [0.00, 0.25]
  for (let c = 0; c < resolution - 1; c++) {
    const [ax, ay, az] = getTopVertex(resolution - 1, c);
    const [bx, by, bz] = getTopVertex(resolution - 1, c + 1);
    pushWallQuad(
      ax, ay, az, bx, by, bz, 0, 0, 1,
      (c / (resolution - 1)) * 0.25,
      ((c + 1) / (resolution - 1)) * 0.25
    );
  }

  // East wall (x = +half, normal = (+1, 0, 0)): u in [0.25, 0.50]
  for (let r = resolution - 1; r > 0; r--) {
    const [ax, ay, az] = getTopVertex(r, resolution - 1);
    const [bx, by, bz] = getTopVertex(r - 1, resolution - 1);
    pushWallQuad(
      ax, ay, az, bx, by, bz, 1, 0, 0,
      0.25 + ((resolution - 1 - r) / (resolution - 1)) * 0.25,
      0.25 + ((resolution - r) / (resolution - 1)) * 0.25
    );
  }

  // North wall (z = -half, normal = (0, 0, -1)): u in [0.50, 0.75]
  for (let c = resolution - 1; c > 0; c--) {
    const [ax, ay, az] = getTopVertex(0, c);
    const [bx, by, bz] = getTopVertex(0, c - 1);
    pushWallQuad(
      ax, ay, az, bx, by, bz, 0, 0, -1,
      0.5 + ((resolution - 1 - c) / (resolution - 1)) * 0.25,
      0.5 + ((resolution - c) / (resolution - 1)) * 0.25
    );
  }

  // West wall (x = -half, normal = (-1, 0, 0)): u in [0.75, 1.00]
  for (let r = 0; r < resolution - 1; r++) {
    const [ax, ay, az] = getTopVertex(r, 0);
    const [bx, by, bz] = getTopVertex(r + 1, 0);
    pushWallQuad(
      ax, ay, az, bx, by, bz, -1, 0, 0,
      0.75 + (r / (resolution - 1)) * 0.25,
      0.75 + ((r + 1) / (resolution - 1)) * 0.25
    );
  }

  // 3. Bottom Base Cap (y = 0, outward normal (0, -1, 0))
  const bottomTriCount = (resolution - 1) * 4;
  const bottomPositions = new Float32Array(bottomTriCount * 9);
  const bottomNormals = new Float32Array(bottomTriCount * 9);
  const bottomUvs = new Float32Array(bottomTriCount * 6);

  let bp = 0;
  let bn = 0;
  let bu = 0;
  const pushBottomTri = (x1: number, z1: number, x2: number, z2: number) => {
    const pts: Array<[number, number]> = [
      [0, 0],
      [x2, z2],
      [x1, z1],
    ];
    for (const [px, pz] of pts) {
      bottomPositions[bp++] = px;
      bottomPositions[bp++] = 0;
      bottomPositions[bp++] = pz;
      bottomNormals[bn++] = 0;
      bottomNormals[bn++] = -1;
      bottomNormals[bn++] = 0;
      bottomUvs[bu++] = px / worldSize + 0.5;
      bottomUvs[bu++] = pz / worldSize + 0.5;
    }
  };

  for (let c = 0; c < resolution - 1; c++) {
    const [ax, , az] = getTopVertex(resolution - 1, c);
    const [bx, , bz] = getTopVertex(resolution - 1, c + 1);
    pushBottomTri(ax, az, bx, bz);
  }
  for (let r = resolution - 1; r > 0; r--) {
    const [ax, , az] = getTopVertex(r, resolution - 1);
    const [bx, , bz] = getTopVertex(r - 1, resolution - 1);
    pushBottomTri(ax, az, bx, bz);
  }
  for (let c = resolution - 1; c > 0; c--) {
    const [ax, , az] = getTopVertex(0, c);
    const [bx, , bz] = getTopVertex(0, c - 1);
    pushBottomTri(ax, az, bx, bz);
  }
  for (let r = 0; r < resolution - 1; r++) {
    const [ax, , az] = getTopVertex(r, 0);
    const [bx, , bz] = getTopVertex(r + 1, 0);
    pushBottomTri(ax, az, bx, bz);
  }

  // 4. Unified Watertight Triangle List for STL / OBJ / signed volume check
  const totalTriangles = topTriCount + wallTriCount + bottomTriCount;
  const watertightTriangles = new Float32Array(totalTriangles * 9);
  let wt = 0;

  for (let i = 0; i < topIndices.length; i += 3) {
    const a = topIndices[i] * 3;
    const b = topIndices[i + 1] * 3;
    const c = topIndices[i + 2] * 3;
    watertightTriangles[wt++] = topPositions[a];
    watertightTriangles[wt++] = topPositions[a + 1];
    watertightTriangles[wt++] = topPositions[a + 2];
    watertightTriangles[wt++] = topPositions[b];
    watertightTriangles[wt++] = topPositions[b + 1];
    watertightTriangles[wt++] = topPositions[b + 2];
    watertightTriangles[wt++] = topPositions[c];
    watertightTriangles[wt++] = topPositions[c + 1];
    watertightTriangles[wt++] = topPositions[c + 2];
  }
  watertightTriangles.set(wallPositions, wt);
  wt += wallPositions.length;
  watertightTriangles.set(bottomPositions, wt);

  const groundHeightAt = (x: number, z: number): number => {
    const u = clamp01((x + half) / worldSize);
    const v = clamp01((z + half) / worldSize);
    const elevM = sampleMeshElevationAtUV(
      {
        resolution,
        sampledElevations,
      } as SolidTerrainMeshData,
      u,
      v
    );
    return elevationToWorldY(elevM);
  };

  return {
    worldSize,
    baseThickness,
    targetReliefY,
    exaggeration,
    resolution,
    sampledMinM: sMin,
    sampledMaxM: sMax,
    reliefSpanM: reliefSpan,
    topPositions,
    topUvs,
    topIndices,
    wallPositions,
    wallNormals,
    wallUvs,
    bottomPositions,
    bottomNormals,
    bottomUvs,
    watertightTriangles,
    triangleCount: totalTriangles,
    sampledElevations,
    elevationToWorldY,
    groundHeightAt,
  };
}

/**
 * Builds a coastal water surface geometry strictly clipped to grid cells where DEM elevation <= `seaLevelM` (0.5 m)
 * and clipped out of the removed SE cutaway quadrant when `clipCutaway` is provided.
 * Returns `null` when no cells are at or below `seaLevelM` (prevents flooding inland lowlands).
 */
export function buildClippedCoastalWaterTriangles(
  mesh: SolidTerrainMeshData,
  seaLevelM = 0.5,
  clipCutaway?: { cutWorldX: number; cutWorldZ: number } | null
): {
  positions: Float32Array;
  uvs: Float32Array;
  triangleCount: number;
  seaWorldY: number;
} | null {
  if (mesh.sampledMinM > seaLevelM) return null;

  const res = mesh.resolution;
  const half = mesh.worldSize * 0.5;
  const elev = mesh.sampledElevations;
  const seaWorldY = mesh.elevationToWorldY(seaLevelM) + 0.006;

  const pos: number[] = [];
  const uvs: number[] = [];

  for (let r = 0; r < res - 1; r++) {
    const v0 = r / (res - 1);
    const v1 = (r + 1) / (res - 1);
    const z0 = -half + v0 * mesh.worldSize;
    const z1 = -half + v1 * mesh.worldSize;
    const zMid = (z0 + z1) * 0.5;

    for (let c = 0; c < res - 1; c++) {
      const u0 = c / (res - 1);
      const u1 = (c + 1) / (res - 1);
      const x0 = -half + u0 * mesh.worldSize;
      const x1 = -half + u1 * mesh.worldSize;
      const xMid = (x0 + x1) * 0.5;

      if (clipCutaway && xMid > clipCutaway.cutWorldX && zMid > clipCutaway.cutWorldZ) {
        continue;
      }

      const e00 = elev[r * res + c];
      const e10 = elev[(r + 1) * res + c];
      const e01 = elev[r * res + (c + 1)];
      const e11 = elev[(r + 1) * res + (c + 1)];
      const cellAvg = (e00 + e10 + e01 + e11) * 0.25;

      // Only flood pixels genuinely at/below seaLevelM (<= 0.5 m)
      if (cellAvg > seaLevelM) continue;

      // Two CCW upward-facing triangles (+Y normal)
      pos.push(
        x0, seaWorldY, z0,
        x0, seaWorldY, z1,
        x1, seaWorldY, z1,

        x0, seaWorldY, z0,
        x1, seaWorldY, z1,
        x1, seaWorldY, z0
      );
      uvs.push(
        u0, 1 - v0,
        u0, 1 - v1,
        u1, 1 - v1,

        u0, 1 - v0,
        u1, 1 - v1,
        u1, 1 - v0
      );
    }
  }

  if (pos.length === 0) return null;

  return {
    positions: new Float32Array(pos),
    uvs: new Float32Array(uvs),
    triangleCount: pos.length / 9,
    seaWorldY,
  };
}

/** Computes signed tetrahedral volume of a closed triangle mesh (>0 confirms outward CCW winding). */
export function computeMeshSignedVolume(triangles: Float32Array): number {
  let vol6 = 0;
  for (let i = 0; i < triangles.length; i += 9) {
    const ax = triangles[i];
    const ay = triangles[i + 1];
    const az = triangles[i + 2];
    const bx = triangles[i + 3];
    const by = triangles[i + 4];
    const bz = triangles[i + 5];
    const cx = triangles[i + 6];
    const cy = triangles[i + 7];
    const cz = triangles[i + 8];
    vol6 +=
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx);
  }
  return vol6 / 6;
}

/**
 * Exports any triangle list (9 floats per triangle in Three.js Y-up space) into a valid IEEE-754
 * Binary STL (84-byte header + 50 bytes/triangle, Z-up CAD convention, scaled to modelWidthMm).
 */
export function exportTrianglesToBinarySTL(
  triangles: Float32Array,
  worldSize: number,
  modelWidthMm = 120,
  headerLabel = 'Maharashtra Geo MCP 3D Terrain Solid (mm)'
): Uint8Array {
  const triCount = Math.floor(triangles.length / 9);
  const scale = modelWidthMm / worldSize;
  const buffer = new ArrayBuffer(84 + triCount * 50);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  for (let i = 0; i < Math.min(80, headerLabel.length); i++) {
    bytes[i] = headerLabel.charCodeAt(i);
  }
  view.setUint32(80, triCount, true);

  let offset = 84;
  // Map Three.js (x right, y up, z south) -> 3D printer Z-up right-handed (X=x, Y=-z, Z=y)
  for (let i = 0; i < triCount * 9; i += 9) {
    const ax = triangles[i] * scale;
    const ay = -triangles[i + 2] * scale;
    const az = triangles[i + 1] * scale;

    const bx = triangles[i + 3] * scale;
    const by = -triangles[i + 5] * scale;
    const bz = triangles[i + 4] * scale;

    const cx = triangles[i + 6] * scale;
    const cy = -triangles[i + 8] * scale;
    const cz = triangles[i + 7] * scale;

    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;

    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;

    view.setFloat32(offset, nx, true);
    view.setFloat32(offset + 4, ny, true);
    view.setFloat32(offset + 8, nz, true);

    view.setFloat32(offset + 12, ax, true);
    view.setFloat32(offset + 16, ay, true);
    view.setFloat32(offset + 20, az, true);

    view.setFloat32(offset + 24, bx, true);
    view.setFloat32(offset + 28, by, true);
    view.setFloat32(offset + 32, bz, true);

    view.setFloat32(offset + 36, cx, true);
    view.setFloat32(offset + 40, cy, true);
    view.setFloat32(offset + 44, cz, true);

    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }

  return bytes;
}

/**
 * Exports a 3D-printable IEEE-754 Binary STL solid (Z-up CAD convention, scaled to modelWidthMm).
 * Default 120 mm × 120 mm tabletop architectural relief print.
 */
export function exportTerrainToBinarySTL(
  mesh: SolidTerrainMeshData,
  modelWidthMm = 120
): Uint8Array {
  return exportTrianglesToBinarySTL(
    mesh.watertightTriangles,
    mesh.worldSize,
    modelWidthMm,
    'Maharashtra Geo MCP Watertight 3D Terrain Solid (mm)'
  );
}

/** Exports named triangle groups to a clean Wavefront .OBJ file (works for Solid, Cutaway, and Exploded modes). */
export function exportGroupsToOBJ(
  groups: ObjTriangleGroup[],
  objectName = 'maharashtra_terrain_model',
  metadataComment = ''
): string {
  const totalTris = groups.reduce((acc, g) => acc + Math.floor(g.triangles.length / 9), 0);
  const lines: string[] = [
    `# Maharashtra Geo-Intelligence MCP — 3D Terrain Mesh`,
    `# Triangles: ${totalTris}${metadataComment ? `, ${metadataComment}` : ''}`,
    `o ${objectName.replace(/[^a-zA-Z0-9_-]+/g, '_')}`,
  ];

  let vBase = 0;
  for (const grp of groups) {
    const vertCount = Math.floor(grp.triangles.length / 3);
    if (vertCount < 3) continue;
    for (let i = 0; i < vertCount; i++) {
      lines.push(
        `v ${grp.triangles[i * 3].toFixed(4)} ${grp.triangles[i * 3 + 1].toFixed(4)} ${grp.triangles[i * 3 + 2].toFixed(4)}`
      );
    }
    lines.push(`g ${grp.name}`);
    for (let i = 0; i < vertCount; i += 3) {
      lines.push(`f ${vBase + i + 1} ${vBase + i + 2} ${vBase + i + 3}`);
    }
    vBase += vertCount;
  }

  return lines.join('\n') + '\n';
}

/** Exports clean Wavefront .OBJ mesh grouped into terrain_surface, strata_walls, and plinth_base. */
export function exportTerrainToOBJ(
  mesh: SolidTerrainMeshData,
  objectName = 'maharashtra_terrain_model'
): string {
  const lines: string[] = [
    `# Maharashtra Geo-Intelligence MCP — 3D Terrain Solid`,
    `# Triangles: ${mesh.triangleCount}, Exaggeration: ${mesh.exaggeration.toFixed(2)}x`,
    `o ${objectName.replace(/[^a-zA-Z0-9_-]+/g, '_')}`,
  ];

  const topVertCount = mesh.topPositions.length / 3;
  for (let i = 0; i < topVertCount; i++) {
    lines.push(
      `v ${mesh.topPositions[i * 3].toFixed(4)} ${mesh.topPositions[i * 3 + 1].toFixed(4)} ${mesh.topPositions[i * 3 + 2].toFixed(4)}`
    );
  }
  for (let i = 0; i < topVertCount; i++) {
    lines.push(`vt ${mesh.topUvs[i * 2].toFixed(4)} ${mesh.topUvs[i * 2 + 1].toFixed(4)}`);
  }

  lines.push('g terrain_surface');
  for (let i = 0; i < mesh.topIndices.length; i += 3) {
    const a = mesh.topIndices[i] + 1;
    const b = mesh.topIndices[i + 1] + 1;
    const c = mesh.topIndices[i + 2] + 1;
    lines.push(`f ${a}/${a} ${b}/${b} ${c}/${c}`);
  }

  let vBase = topVertCount;
  const wallVertCount = mesh.wallPositions.length / 3;
  for (let i = 0; i < wallVertCount; i++) {
    lines.push(
      `v ${mesh.wallPositions[i * 3].toFixed(4)} ${mesh.wallPositions[i * 3 + 1].toFixed(4)} ${mesh.wallPositions[i * 3 + 2].toFixed(4)}`
    );
  }
  lines.push('g strata_walls');
  for (let i = 0; i < wallVertCount; i += 3) {
    lines.push(`f ${vBase + i + 1} ${vBase + i + 2} ${vBase + i + 3}`);
  }
  vBase += wallVertCount;

  const botVertCount = mesh.bottomPositions.length / 3;
  for (let i = 0; i < botVertCount; i++) {
    lines.push(
      `v ${mesh.bottomPositions[i * 3].toFixed(4)} ${mesh.bottomPositions[i * 3 + 1].toFixed(4)} ${mesh.bottomPositions[i * 3 + 2].toFixed(4)}`
    );
  }
  lines.push('g plinth_base');
  for (let i = 0; i < botVertCount; i += 3) {
    lines.push(`f ${vBase + i + 1} ${vBase + i + 2} ${vBase + i + 3}`);
  }

  return lines.join('\n') + '\n';
}

/**
 * Generates a dimensioned vector SVG technical elevation blueprint:
 * Topographic contour plan view + W->E cross-section + N->S cross-section + CAD title block.
 */
export function exportTerrainBlueprintSVG(
  grid: TerrainGridData,
  exaggeration = 2.4
): string {
  const planRes = Math.min(64, Math.max(24, grid.rows));
  const sampled = upsampleElevationGrid(grid, planRes);

  const planX = 56;
  const planY = 76;
  const planSize = 480;
  const stepPx = planSize / (planRes - 1);

  const levelCount = 9;
  const contourPaths: string[] = [];
  for (let l = 1; l <= levelCount; l++) {
    const levelElev = grid.min_m + (l / (levelCount + 1)) * Math.max(1, grid.relief_m);
    const segs = extractMarchingSquaresSegments(sampled, planRes, planRes, levelElev, stepPx);
    if (segs.length === 0) continue;
    const isMajor = l % 3 === 0;
    const d = segs
      .map(
        (s) =>
          `M${(planX + s.x1).toFixed(1)},${(planY + s.y1).toFixed(1)}L${(planX + s.x2).toFixed(1)},${(planY + s.y2).toFixed(1)}`
      )
      .join('');
    contourPaths.push(
      `<path d="${d}" fill="none" stroke="${isMajor ? '#1f2937' : '#64748b'}" stroke-width="${isMajor ? '1.35' : '0.75'}" opacity="${isMajor ? '0.92' : '0.68'}"/>`
    );
  }

  const cellRects: string[] = [];
  const cellW = planSize / (planRes - 1);
  for (let r = 0; r < planRes - 1; r++) {
    for (let c = 0; c < planRes - 1; c++) {
      const e = sampled[r * planRes + c];
      const t = (e - grid.min_m) / Math.max(1, grid.relief_m);
      const [rr, gg, bb] = interpolateColorRamp(HYPSOMETRIC_COLOR_STOPS, t);
      cellRects.push(
        `<rect x="${(planX + c * cellW).toFixed(1)}" y="${(planY + r * cellW).toFixed(1)}" width="${(cellW + 0.5).toFixed(1)}" height="${(cellW + 0.5).toFixed(1)}" fill="rgb(${rr},${gg},${bb})" opacity="0.28"/>`
      );
    }
  }

  const midIdx = Math.floor(planRes / 2);
  const buildSectionSvg = (
    values: number[],
    boxX: number,
    boxY: number,
    boxW: number,
    boxH: number,
    title: string,
    leftLabel: string,
    rightLabel: string
  ) => {
    const padY = 26;
    const plotH = boxH - padY - 30;
    const baseY = boxY + boxH - 24;
    const relief = Math.max(1, grid.relief_m);
    const pts = values.map((val, idx) => {
      const px = boxX + (idx / (values.length - 1)) * boxW;
      const py = baseY - ((val - grid.min_m) / relief) * plotH * 0.85 - 10;
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    });
    const polyPts = `${boxX},${baseY} ${pts.join(' ')} ${boxX + boxW},${baseY}`;
    const linePts = pts.join(' ');
    return `
      <g>
        <text x="${boxX}" y="${boxY - 10}" font-family="ui-monospace,monospace" font-size="11" font-weight="700" fill="#141619">${title}</text>
        <rect x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}" fill="#fcfcfa" stroke="#cbd5e1" stroke-width="1"/>
        <line x1="${boxX}" y1="${(boxY + padY + 8).toFixed(1)}" x2="${boxX + boxW}" y2="${(boxY + padY + 8).toFixed(1)}" stroke="#e2e8f0" stroke-dasharray="4 4"/>
        <line x1="${boxX}" y1="${(boxY + boxH * 0.55).toFixed(1)}" x2="${boxX + boxW}" y2="${(boxY + boxH * 0.55).toFixed(1)}" stroke="#e2e8f0" stroke-dasharray="4 4"/>
        <polygon points="${polyPts}" fill="#d6d3cb" stroke="none" opacity="0.65"/>
        <polyline points="${linePts}" fill="none" stroke="#1e293b" stroke-width="2"/>
        <line x1="${boxX}" y1="${baseY}" x2="${boxX + boxW}" y2="${baseY}" stroke="#475569" stroke-width="1.2"/>
        <text x="${boxX + 6}" y="${boxY + 18}" font-family="ui-monospace,monospace" font-size="10" fill="#475569">MAX ${grid.max_m} m</text>
        <text x="${boxX + 6}" y="${baseY - 4}" font-family="ui-monospace,monospace" font-size="10" fill="#475569">MIN ${grid.min_m} m</text>
        <text x="${boxX + 4}" y="${boxY + boxH - 6}" font-family="ui-monospace,monospace" font-size="10" fill="#64748b">${leftLabel}</text>
        <text x="${boxX + boxW - 4}" y="${boxY + boxH - 6}" text-anchor="end" font-family="ui-monospace,monospace" font-size="10" fill="#64748b">${rightLabel}</text>
      </g>
    `;
  };

  const weSlice: number[] = [];
  const nsSlice: number[] = [];
  for (let i = 0; i < planRes; i++) {
    weSlice.push(sampled[midIdx * planRes + i]);
    nsSlice.push(sampled[i * planRes + midIdx]);
  }

  const safeTitle = grid.center.name.replace(/[<>&"]/g, '');
  const safeDistrict = grid.center.district.replace(/[<>&"]/g, '');
  const spanKm = (grid.radius_km * 2).toFixed(1);
  const srcText = (grid.source_label || grid.source).replace(/[<>&"]/g, '');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1160 760" width="1160" height="760">
  <rect width="1160" height="760" fill="#f7f6f2"/>
  <rect x="20" y="20" width="1120" height="720" fill="#ffffff" stroke="#141619" stroke-width="1.5"/>

  <text x="56" y="54" font-family="ui-monospace,monospace" font-size="12" font-weight="700" fill="#141619">PLAN VIEW — TOPOGRAPHIC CONTOURS (${spanKm} × ${spanKm} KM · ${grid.rows}×${grid.cols} DEM)</text>
  <rect x="${planX}" y="${planY}" width="${planSize}" height="${planSize}" fill="#faf9f5" stroke="#141619" stroke-width="1.2"/>
  ${cellRects.join('')}
  ${contourPaths.join('')}
  <line x1="${planX}" y1="${planY + planSize / 2}" x2="${planX + planSize}" y2="${planY + planSize / 2}" stroke="#1d4ed8" stroke-width="1" stroke-dasharray="6 4"/>
  <line x1="${planX + planSize / 2}" y1="${planY}" x2="${planX + planSize / 2}" y2="${planY + planSize}" stroke="#dc2626" stroke-width="1" stroke-dasharray="6 4"/>
  <text x="${planX + 8}" y="${planY + planSize / 2 - 6}" font-family="ui-monospace,monospace" font-size="10" fill="#1d4ed8">A-A' (W→E)</text>
  <text x="${planX + planSize / 2 + 6}" y="${planY + 16}" font-family="ui-monospace,monospace" font-size="10" fill="#dc2626">B-B' (N→S)</text>

  ${buildSectionSvg(weSlice, 592, 92, 512, 206, "SECTION A-A' — WEST TO EAST ELEVATION PROFILE", `W ${grid.bounds.west.toFixed(4)}°`, `E ${grid.bounds.east.toFixed(4)}°`)}
  ${buildSectionSvg(nsSlice, 592, 348, 512, 206, "SECTION B-B' — NORTH TO SOUTH ELEVATION PROFILE", `N ${grid.bounds.north.toFixed(4)}°`, `S ${grid.bounds.south.toFixed(4)}°`)}

  <g transform="translate(56, 596)">
    <rect x="0" y="0" width="1048" height="114" fill="#faf9f5" stroke="#141619" stroke-width="1.2"/>
    <line x1="560" y1="0" x2="560" y2="114" stroke="#cbd5e1" stroke-width="1"/>
    <line x1="810" y1="0" x2="810" y2="114" stroke="#cbd5e1" stroke-width="1"/>
    <text x="18" y="30" font-family="system-ui,sans-serif" font-size="18" font-weight="700" fill="#141619">${safeTitle}</text>
    <text x="18" y="54" font-family="ui-monospace,monospace" font-size="11.5" fill="#475569">${safeDistrict} District, Maharashtra · ${grid.center.lat.toFixed(5)}°N, ${grid.center.lon.toFixed(5)}°E</text>
    <text x="18" y="78" font-family="ui-monospace,monospace" font-size="11" fill="#64748b">DEM SOURCE: ${srcText} (${grid.spacing_m} m grid)</text>
    <text x="18" y="98" font-family="ui-monospace,monospace" font-size="10.5" fill="#64748b">MAHARASHTRA GEO-INTELLIGENCE MCP · ELEVATION BLUEPRINT (NO PROCEDURAL NOISE)</text>

    <text x="580" y="30" font-family="ui-monospace,monospace" font-size="10.5" font-weight="700" fill="#141619">ELEVATION METRICS</text>
    <text x="580" y="54" font-family="ui-monospace,monospace" font-size="11" fill="#334155">MIN: ${grid.min_m} m ASL</text>
    <text x="580" y="74" font-family="ui-monospace,monospace" font-size="11" fill="#334155">MAX: ${grid.max_m} m ASL</text>
    <text x="580" y="94" font-family="ui-monospace,monospace" font-size="11" fill="#334155">RELIEF: ${grid.relief_m} m (Z×${exaggeration.toFixed(1)})</text>

    <text x="830" y="30" font-family="ui-monospace,monospace" font-size="10.5" font-weight="700" fill="#141619">SOLID CAD SPEC</text>
    <text x="830" y="54" font-family="ui-monospace,monospace" font-size="11" fill="#334155">FOOTPRINT: ${spanKm} × ${spanKm} km</text>
    <text x="830" y="74" font-family="ui-monospace,monospace" font-size="11" fill="#334155">STL PRINT: 120 × 120 mm</text>
    <text x="830" y="94" font-family="ui-monospace,monospace" font-size="11" fill="#334155">MANIFOLD: WATERTIGHT</text>
  </g>
</svg>`;
}

/**
 * Generates an executable OpenSCAD script (.scad) paired with an exact DEM heightmap matrix (.dat)
 * for OpenSCAD's built-in `surface()` primitive.
 *
 * Units & orientation:
 * - `.dat` contains `grid.rows` rows × `grid.cols` columns of exact DEM elevations in meters ASL,
 *   ordered South-to-North (row `rows - 1` first -> row `0` last) and West-to-East per OpenSCAD `surface()`.
 * - `.scad` scales X/Y to `modelWidthMm` (mm), Z to physical meters * exaggeration, and mounts on a flat plinth.
 */
export function generateOpenScadTerrainExport(
  grid: TerrainGridData,
  exaggeration: number,
  modelWidthMm = 120,
  fileSlugOverride?: string
): OpenScadExportBundle {
  const slug = (
    fileSlugOverride ||
    `${grid.center.district.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${(grid.radius_km * 2).toFixed(1).replace('.', 'p')}km`
  ).replace(/[^a-zA-Z0-9_-]+/g, '_');

  const datFilename = `${slug}_heightmap.dat`;
  const scadFilename = `${slug}_terrain.scad`;
  const spanM = Math.max(200, Math.round(grid.radius_km * 2 * 1000));
  const plinthHeightMm = 10.0;
  const xyStepMm = modelWidthMm / Math.max(1, grid.cols - 1);
  const zScaleMmPerM = (modelWidthMm / spanM) * exaggeration;

  // Build exact OpenSCAD surface() .dat matrix:
  // OpenSCAD reads row 0 of .dat at Y = 0 (South) and row rows-1 at Y = rows-1 (North).
  const datLines: string[] = [];
  for (let r = grid.rows - 1; r >= 0; r--) {
    const rowValues: string[] = [];
    for (let c = 0; c < grid.cols; c++) {
      const val = grid.elevations_m[r * grid.cols + c] ?? grid.min_m;
      rowValues.push(val.toFixed(2));
    }
    datLines.push(rowValues.join(' '));
  }
  const dat = datLines.join('\n') + '\n';

  const scad = `// Executable OpenSCAD 3D Terrain Solid — ${grid.center.name} (${grid.center.district})
// Coordinates: ${grid.center.lat.toFixed(5)}°N, ${grid.center.lon.toFixed(5)}°E
// Bounding Box: S=${grid.bounds.south}, W=${grid.bounds.west}, N=${grid.bounds.north}, E=${grid.bounds.east}
// DEM Source: ${grid.source_label || grid.source} (${grid.rows}x${grid.cols} grid, ${grid.spacing_m} m spacing)
// Elevation Range: ${grid.min_m} m to ${grid.max_m} m ASL (Relief ${grid.relief_m} m)
// Units: millimeters (mm). Keep "${datFilename}" in the same directory as this .scad file.
// Render CLI: openscad -o ${slug}_terrain.stl ${scadFilename}

heightmap_file = "${datFilename}";
grid_rows = ${grid.rows};
grid_cols = ${grid.cols};
span_m = ${spanM};
elev_min_m = ${grid.min_m.toFixed(2)};
elev_max_m = ${grid.max_m.toFixed(2)};
vertical_exaggeration = ${exaggeration.toFixed(2)};

model_width_mm = ${modelWidthMm.toFixed(2)};
plinth_height_mm = ${plinthHeightMm.toFixed(2)};
xy_step_mm = model_width_mm / (grid_cols - 1); // ${xyStepMm.toFixed(4)} mm/cell
z_scale_mm_per_m = (model_width_mm / span_m) * vertical_exaggeration; // ${zScaleMmPerM.toFixed(6)} mm/m
terrain_relief_mm = max(0.5, (elev_max_m - elev_min_m) * z_scale_mm_per_m);

module terrain_relief_block() {
  union() {
    // Solid flat plinth base (0 .. plinth_height_mm)
    translate([-model_width_mm / 2, -model_width_mm / 2, 0])
      cube([model_width_mm, model_width_mm, plinth_height_mm]);

    // DEM surface scaled from exact meters ASL in .dat (clipped strictly above z = 0)
    intersection() {
      translate([-model_width_mm / 2, -model_width_mm / 2, 0])
        cube([model_width_mm, model_width_mm, plinth_height_mm + terrain_relief_mm + 2]);

      translate([0, 0, plinth_height_mm - elev_min_m * z_scale_mm_per_m])
        scale([xy_step_mm, xy_step_mm, z_scale_mm_per_m])
          surface(file = heightmap_file, center = true, convexity = 5);
    }
  }
}

terrain_relief_block();
`;

  return {
    scad,
    dat,
    scadFilename,
    datFilename,
    rows: grid.rows,
    cols: grid.cols,
    min_m: grid.min_m,
    max_m: grid.max_m,
    relief_m: grid.relief_m,
    spacing_m: grid.spacing_m,
    modelWidthMm,
    plinthHeightMm,
  };
}

/** Computes RGB color [0..255] for a given terrain drape mode at (lat, lon, normalizedElev 0..1). */
export function sampleDrapeColor(
  mode: TerrainDrapeMode,
  lat: number,
  lon: number,
  elevNorm: number,
  profile: AreaProfile
): [number, number, number] {
  if (mode === 'topographic') {
    return interpolateColorRamp(HYPSOMETRIC_COLOR_STOPS, elevNorm);
  }
  if (mode === 'satellite_relief') {
    return interpolateColorRamp(SATELLITE_RELIEF_STOPS, elevNorm);
  }
  if (mode === 'aqi') {
    const eaqi = sampleAqiField(lat, lon, profile, 13);
    return interpolateColorRamp(AQI_COLOR_STOPS, normalizeEaqi(eaqi));
  }
  if (mode === 'rainfall') {
    const rain = sampleRainfallField(lat, lon, profile, 13);
    return interpolateColorRamp(RAINFALL_COLOR_STOPS, clamp01((rain - 300) / 3100));
  }
  const scalarLayer = mode as Exclude<LayerId, 'aqi' | 'wind' | 'rainfall' | 'infra' | 'surface_water'>;
  const val = sampleRegionalScalarField(scalarLayer, lat, lon, profile, 13);
  switch (scalarLayer) {
    case 'groundwater':
      return interpolateColorRamp(GROUNDWATER_COLOR_STOPS, val);
    case 'minerals':
      return interpolateColorRamp(MINERALS_COLOR_STOPS, val);
    case 'soil':
      return interpolateColorRamp(SOIL_COLOR_STOPS, val);
    case 'forest':
      return interpolateColorRamp(FOREST_COLOR_STOPS, val);
    case 'crops':
      return interpolateColorRamp(CROPS_COLOR_STOPS, val);
  }
}
