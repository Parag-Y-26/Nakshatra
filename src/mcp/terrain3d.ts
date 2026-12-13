import type { AreaProfile, LayerId, TerrainValue } from '../types/geo';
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
  fbm2D,
  interpolateColorRamp,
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
  /** Row-major (row 0 = North, row rows-1 = South; col 0 = West, col cols-1 = East) elevations in meters ASL. */
  elevations_m: number[];
  min_m: number;
  max_m: number;
  mean_m: number;
  relief_m: number;
  source: string;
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
  /** High-res upsampled elevation grid in meters (resolution x resolution). */
  sampledElevations: Float32Array;
  /** Helper mapping any elevation (m) to exact world Y coordinate. */
  elevationToWorldY: (elevM: number) => number;
  /** Helper mapping world (x, z) inside [-worldSize/2, +worldSize/2] to exact surface Y. */
  groundHeightAt: (x: number, z: number) => number;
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

/** Generate grid sample points directly from exact geographic bounds (North->South, West->East). */
export function buildGridSampleCoordinatesFromBounds(
  bounds: { south: number; west: number; north: number; east: number },
  rows = 10,
  cols = 10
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
  rows = 10,
  cols = 10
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

/**
 * Deterministic physically-grounded terrain synthesis anchored to the 5-point DEM stencil
 * (used only when live Open-Meteo Copernicus DEM batch request is offline or rate-limited).
 */
export function synthesizeFallbackTerrainGrid(
  lat: number,
  lon: number,
  radiusKm: number,
  placeName: string,
  district: string,
  terrainHint?: TerrainValue | null,
  rows = 10,
  cols = 10,
  explicitBounds?: { south: number; west: number; north: number; east: number } | null
): TerrainGridData {
  const { bounds, points } = explicitBounds
    ? buildGridSampleCoordinatesFromBounds(explicitBounds, rows, cols)
    : buildGridSampleCoordinates(lat, lon, radiusKm, rows, cols);
  const centerElev = terrainHint?.elevation_m ?? 520;
  const slopeDeg = terrainHint?.slope_deg ?? 4.5;
  const aspectRad = ((terrainHint?.aspect_deg ?? 120) * Math.PI) / 180;
  const hintRelief = Math.max(45, (terrainHint?.relief_m ?? 60) * (radiusKm / 1.5));

  // Tilt plane matching real slope & aspect (aspect = downslope direction)
  const downX = Math.sin(aspectRad);
  const downY = Math.cos(aspectRad);
  const slopeGrad = Math.tan((Math.min(18, Math.max(1.5, slopeDeg)) * Math.PI) / 180);

  const elevations: number[] = points.map((pt, idx) => {
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    const u = cols > 1 ? c / (cols - 1) - 0.5 : 0; // -0.5..+0.5 W->E
    const v = rows > 1 ? 0.5 - r / (rows - 1) : 0; // +0.5..-0.5 N->S
    const dxM = u * radiusKm * 2000;
    const dyM = v * radiusKm * 2000;
    const planeOffset = -(dxM * downX + dyM * downY) * slopeGrad * 0.32;

    const ridge = (fbm2D(pt.lon * 26 + 3.7, pt.lat * 26 - 1.9) - 0.5) * hintRelief * 1.45;
    const terrace =
      Math.sin((pt.lon * 42 - pt.lat * 31) + fbm2D(pt.lon * 14, pt.lat * 14) * 3.1) *
      hintRelief *
      0.24;
    const valleyCarve = -Math.exp(-((u + 0.14) ** 2 + (v - 0.08) ** 2) * 14) * hintRelief * 0.38;

    return Math.max(0, Math.round((centerElev + planeOffset + ridge + terrace + valleyCarve) * 10) / 10);
  });

  const stats = summarizeElevationArray(elevations);
  return {
    center: { lat, lon, name: placeName, district },
    radius_km: radiusKm,
    bounds,
    rows,
    cols,
    elevations_m: elevations,
    ...stats,
    source: 'Deterministic Relief Model (anchored to 5-point DEM stencil)',
    stale: false,
    retrieved_at: new Date().toISOString(),
  };
}

function catmullRom1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/** Bicubic Catmull-Rom elevation sampling at normalized UV (u: 0 W -> 1 E, v: 0 N -> 1 S). */
export function sampleGridElevationUV(grid: TerrainGridData, uRaw: number, vRaw: number): number {
  const u = clamp01(uRaw);
  const v = clamp01(vRaw);
  const { rows, cols, elevations_m } = grid;
  if (rows === 1 && cols === 1) return elevations_m[0] ?? 0;

  const gx = u * (cols - 1);
  const gy = v * (rows - 1);
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const tx = gx - ix;
  const ty = gy - iy;

  const at = (r: number, c: number) => {
    const cr = Math.max(0, Math.min(rows - 1, r));
    const cc = Math.max(0, Math.min(cols - 1, c));
    return elevations_m[cr * cols + cc] ?? 0;
  };

  const rowVals = [0, 0, 0, 0];
  for (let j = -1; j <= 2; j++) {
    rowVals[j + 1] = catmullRom1D(
      at(iy + j, ix - 1),
      at(iy + j, ix),
      at(iy + j, ix + 1),
      at(iy + j, ix + 2),
      tx
    );
  }
  const interp = catmullRom1D(rowVals[0], rowVals[1], rowVals[2], rowVals[3], ty);
  // Clamp gentle Catmull-Rom overshoot
  const margin = Math.max(1, grid.relief_m * 0.08);
  return Math.max(grid.min_m - margin, Math.min(grid.max_m + margin, interp));
}

/** Upsample coarse DEM grid (e.g. 10x10) to smooth mesh resolution (e.g. 48x48). */
export function upsampleElevationGrid(grid: TerrainGridData, resolution = 48): Float32Array {
  const res = Math.max(8, Math.min(96, Math.round(resolution)));
  const out = new Float32Array(res * res);
  const microAmp = Math.min(6, grid.relief_m * 0.018);

  for (let r = 0; r < res; r++) {
    const v = r / (res - 1);
    const lat = grid.bounds.north - v * (grid.bounds.north - grid.bounds.south);
    for (let c = 0; c < res; c++) {
      const u = c / (res - 1);
      const lon = grid.bounds.west + u * (grid.bounds.east - grid.bounds.west);
      const base = sampleGridElevationUV(grid, u, v);
      // Tiny earth-anchored ridge micro-texture (zero on outer skirt border so boundaries stay exact)
      const edgeFade = Math.sin(u * Math.PI) * Math.sin(v * Math.PI);
      const micro = (fbm2D(lon * 85 + 5.2, lat * 85 - 3.4) - 0.5) * microAmp * edgeFade;
      out[r * res + c] = base + micro;
    }
  }
  return out;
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
  const resolution = Math.max(8, Math.min(80, Math.round(options.resolution ?? 48)));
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
  // Ensure even very flat river plains remain readable while steep Ghats remain proportional
  const targetReliefY = Math.min(3.5, Math.max(0.24 * Math.sqrt(exaggeration), physicalReliefY));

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
    // Quad: topA -> botA -> botB -> topB. Check CCW order so (botA - topA) x (botB - topA) points along (nx,ny,nz).
    // Let's push two triangles: (topA, botA, botB) and (topA, botB, topB)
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

  // South wall (z = +half, normal = (0, 0, +1)): traverse West->East (c: 0..res-2)
  // (0, -ay, 0) x (+dx, 0, 0) = (0, 0, +ay*dx) -> +Z outward!
  for (let c = 0; c < resolution - 1; c++) {
    const [ax, ay, az] = getTopVertex(resolution - 1, c);
    const [bx, by, bz] = getTopVertex(resolution - 1, c + 1);
    pushWallQuad(ax, ay, az, bx, by, bz, 0, 0, 1, c / (resolution - 1), (c + 1) / (resolution - 1));
  }

  // East wall (x = +half, normal = (+1, 0, 0)): traverse South->North (r: res-1 down to 1)
  // (0, -ay, 0) x (0, 0, -dz) = (+ay*dz, 0, 0) -> +X outward!
  for (let r = resolution - 1; r > 0; r--) {
    const [ax, ay, az] = getTopVertex(r, resolution - 1);
    const [bx, by, bz] = getTopVertex(r - 1, resolution - 1);
    pushWallQuad(
      ax,
      ay,
      az,
      bx,
      by,
      bz,
      1,
      0,
      0,
      (resolution - 1 - r) / (resolution - 1),
      (resolution - r) / (resolution - 1)
    );
  }

  // North wall (z = -half, normal = (0, 0, -1)): traverse East->West (c: res-1 down to 1)
  // (0, -ay, 0) x (-dx, 0, 0) = (0, 0, -ay*dx) -> -Z outward!
  for (let c = resolution - 1; c > 0; c--) {
    const [ax, ay, az] = getTopVertex(0, c);
    const [bx, by, bz] = getTopVertex(0, c - 1);
    pushWallQuad(
      ax,
      ay,
      az,
      bx,
      by,
      bz,
      0,
      0,
      -1,
      (resolution - 1 - c) / (resolution - 1),
      (resolution - c) / (resolution - 1)
    );
  }

  // West wall (x = -half, normal = (-1, 0, 0)): traverse North->South (r: 0..res-2)
  // (0, -ay, 0) x (0, 0, +dz) = (-ay*dz, 0, 0) -> -X outward!
  for (let r = 0; r < resolution - 1; r++) {
    const [ax, ay, az] = getTopVertex(r, 0);
    const [bx, by, bz] = getTopVertex(r + 1, 0);
    pushWallQuad(ax, ay, az, bx, by, bz, -1, 0, 0, r / (resolution - 1), (r + 1) / (resolution - 1));
  }

  // 3. Bottom Base Cap (y = 0, outward normal (0, -1, 0))
  // Edge fan along the exact boundary perimeter guarantees zero T-junctions for watertight STL!
  const bottomTriCount = (resolution - 1) * 4;
  const bottomPositions = new Float32Array(bottomTriCount * 9);
  const bottomNormals = new Float32Array(bottomTriCount * 9);
  const bottomUvs = new Float32Array(bottomTriCount * 6);

  let bp = 0;
  let bn = 0;
  let bu = 0;
  const pushBottomTri = (x1: number, z1: number, x2: number, z2: number) => {
    // Center (0,0,0), (x2,0,z2), (x1,0,z1) -> verify outward -Y normal:
    // For South edge (z=+half, x1 < x2): e1 = (x2, 0, +half), e2 = (x1, 0, +half)
    // e1 x e2 = (0, half*(x1 - x2), 0) -> negative Y! Outward -Y!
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
    const gx = u * (resolution - 1);
    const gy = v * (resolution - 1);
    const c0 = Math.min(resolution - 2, Math.floor(gx));
    const r0 = Math.min(resolution - 2, Math.floor(gy));
    const fx = gx - c0;
    const fy = gy - r0;

    const e00 = sampledElevations[r0 * resolution + c0];
    const e10 = sampledElevations[r0 * resolution + c0 + 1];
    const e01 = sampledElevations[(r0 + 1) * resolution + c0];
    const e11 = sampledElevations[(r0 + 1) * resolution + c0 + 1];
    const eTop = e00 + (e10 - e00) * fx;
    const eBot = e01 + (e11 - e01) * fx;
    return elevationToWorldY(eTop + (eBot - eTop) * fy);
  };

  return {
    worldSize,
    baseThickness,
    targetReliefY,
    exaggeration,
    resolution,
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
 * Exports a 3D-printable IEEE-754 Binary STL solid (Z-up CAD convention, scaled to modelWidthMm).
 * Default 120 mm × 120 mm tabletop architectural relief print.
 */
export function exportTerrainToBinarySTL(
  mesh: SolidTerrainMeshData,
  modelWidthMm = 120
): Uint8Array {
  const triCount = mesh.triangleCount;
  const scale = modelWidthMm / mesh.worldSize;
  const buffer = new ArrayBuffer(84 + triCount * 50);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const headerText = 'Maharashtra Geo MCP x Sculta Watertight 3D Terrain Solid (mm)';
  for (let i = 0; i < Math.min(80, headerText.length); i++) {
    bytes[i] = headerText.charCodeAt(i);
  }
  view.setUint32(80, triCount, true);

  let offset = 84;
  const tris = mesh.watertightTriangles;

  // Map Three.js (x right, y up, z south) -> 3D printer Z-up right-handed (X=x, Y=-z, Z=y)
  for (let i = 0; i < tris.length; i += 9) {
    const ax = tris[i] * scale;
    const ay = -tris[i + 2] * scale;
    const az = tris[i + 1] * scale;

    const bx = tris[i + 3] * scale;
    const by = -tris[i + 5] * scale;
    const bz = tris[i + 4] * scale;

    const cx = tris[i + 6] * scale;
    const cy = -tris[i + 8] * scale;
    const cz = tris[i + 7] * scale;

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

/** Exports clean Wavefront .OBJ mesh grouped into terrain_surface, strata_walls, and plinth_base. */
export function exportTerrainToOBJ(
  mesh: SolidTerrainMeshData,
  objectName = 'maharashtra_terrain_model'
): string {
  const lines: string[] = [
    `# Maharashtra Geo-Intelligence MCP — Sculta-Compatible 3D Terrain Solid`,
    `# Triangles: ${mesh.triangleCount}, Exaggeration: ${mesh.exaggeration.toFixed(2)}x`,
    `o ${objectName.replace(/[^a-zA-Z0-9_-]+/g, '_')}`,
  ];

  // Top surface vertices + UVs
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

  // Wall vertices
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

  // Bottom cap vertices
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
 * Generates a Sculta-inspired dimensioned vector SVG technical elevation blueprint:
 * Topographic contour plan view + W->E cross-section + N->S cross-section + CAD title block.
 */
export function exportTerrainBlueprintSVG(
  grid: TerrainGridData,
  exaggeration = 2.4
): string {
  const planRes = 36;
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

  // Hypsometric fill cells (soft architectural tint beneath contours)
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

  // Cross-sections through center row (W -> E) and center col (N -> S)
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

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1160 760" width="1160" height="760">
  <rect width="1160" height="760" fill="#f7f6f2"/>
  <rect x="20" y="20" width="1120" height="720" fill="#ffffff" stroke="#141619" stroke-width="1.5"/>

  <text x="56" y="54" font-family="ui-monospace,monospace" font-size="12" font-weight="700" fill="#141619">PLAN VIEW — TOPOGRAPHIC CONTOURS (${spanKm} × ${spanKm} KM)</text>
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
    <text x="18" y="78" font-family="ui-monospace,monospace" font-size="11" fill="#64748b">DEM SOURCE: ${grid.source.replace(/[<>&"]/g, '')}</text>
    <text x="18" y="98" font-family="ui-monospace,monospace" font-size="10.5" fill="#64748b">MAHARASHTRA GEO-INTELLIGENCE MCP · SCULTA SOLID TERRAIN BLUEPRINT</text>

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
 * Generates a reproducible Sculta-Pipe declarative CAD modeling recipe + MCP JSON invocation
 * aligned with wrong-nebula/sculta's pipe workflow (box | bevel | heightfield | draw | export).
 */
export function generateScultaPipeScript(
  grid: TerrainGridData,
  exaggeration: number,
  drapeMode: TerrainDrapeMode
): string {
  const slug = grid.center.district.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const spanM = Math.round(grid.radius_km * 2 * 1000);
  const printW = 120;
  const plinthH = 10.2;
  const peakH = Math.round((plinthH + (grid.relief_m / spanM) * printW * exaggeration) * 10) / 10;

  return `# Sculta-Pipe Terrain Solid — ${grid.center.name} (${grid.center.district})
# Coordinates: ${grid.center.lat.toFixed(5)}°N, ${grid.center.lon.toFixed(5)}°E · Span: ${(grid.radius_km * 2).toFixed(1)} km
# DEM Range: ${grid.min_m}m – ${grid.max_m}m (Relief ${grid.relief_m}m, Vertical Exaggeration ${exaggeration.toFixed(1)}x)

plinth = box(${printW}, ${printW}, ${plinthH})
  | bevel(1.2, edges="bottom")
  | color("#3f3c37")

relief = heightfield(
    grid="${grid.rows}x${grid.cols}_copernicus_dem90",
    bounds=[${grid.bounds.south}, ${grid.bounds.west}, ${grid.bounds.north}, ${grid.bounds.east}],
    elev_range=[${grid.min_m}, ${grid.max_m}],
    exaggeration=${exaggeration.toFixed(2)},
    drape="${drapeMode}"
  )
  | translate(0, 0, ${plinthH})

model = union(plinth, relief) # watertight manifold (${printW}x${printW}x${peakH} mm)

# Headless Sculta CAD pipeline commands:
# sculta draw   ${slug}_terrain.sculta --views top,front,right,iso -o ${slug}_blueprint.svg
# sculta export ${slug}_terrain.sculta -o ${slug}_terrain.stl
# sculta export ${slug}_terrain.sculta -o ${slug}_terrain.obj`;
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
    return interpolateColorRamp(AQI_COLOR_STOPS, clamp01((eaqi - 15) / 145));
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
