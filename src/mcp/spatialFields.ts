import type { AreaProfile, LayerId, LiveSpatialGrid, LiveSpatialGridPoint } from '../types/geo';
import { classifyDistrictAquifer } from './data/aquiferClass';
import { MH_DISTRICTS } from './data/mhDistricts';
import {
  isPointInMaharashtra,
  MH_DISTRICT_RAINFALL_MM,
  MH_FOREST_RESERVES,
  MH_MAJOR_RIVERS,
  MH_MINERAL_DEPOSITS,
  MH_WATER_BODIES,
} from './data/mhGeoAtlas';
import { MH_SOIL_BY_DISTRICT, type SoilClassId } from './data/mhSoilByDistrict';

export interface ColorStop {
  t: number; // 0..1
  r: number;
  g: number;
  b: number;
  label?: string;
}

export interface LayerLegendScale {
  title: string;
  unit: string;
  cssGradient: string;
  ticks: string[];
  description: string;
  dataSource: string;
}

export function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/** Deterministic smooth 2D hash noise (retained solely for 3D terrain micro-texture helpers, never for fake map overlays). */
export function valueNoise2D(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;

  const hash = (ix: number, iy: number): number => {
    const n = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123;
    return n - Math.floor(n);
  };

  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);

  const a = hash(xi, yi);
  const b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1);
  const d = hash(xi + 1, yi + 1);

  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** Two-octave fractal Brownian motion in [0, 1]. */
export function fbm2D(x: number, y: number): number {
  return valueNoise2D(x, y) * 0.65 + valueNoise2D(x * 2.03 + 17.3, y * 2.03 - 9.1) * 0.35;
}

export function interpolateColorRamp(stops: ColorStop[], tRaw: number): [number, number, number] {
  const t = clamp01(tRaw);
  if (t <= stops[0].t) return [stops[0].r, stops[0].g, stops[0].b];
  const last = stops[stops.length - 1];
  if (t >= last.t) return [last.r, last.g, last.b];

  for (let i = 0; i < stops.length - 1; i++) {
    const s0 = stops[i];
    const s1 = stops[i + 1];
    if (t >= s0.t && t <= s1.t) {
      const f = s1.t === s0.t ? 0 : (t - s0.t) / (s1.t - s0.t);
      return [
        Math.round(s0.r + (s1.r - s0.r) * f),
        Math.round(s0.g + (s1.g - s0.g) * f),
        Math.round(s0.b + (s1.b - s0.b) * f),
      ];
    }
  }
  return [last.r, last.g, last.b];
}

export const AQI_EAQI_BREAKPOINTS = [0, 20, 40, 60, 80, 100, 120] as const;
export const AQI_EAQI_MAX = 120;

/**
 * Shared European AQI normalization [0..1] used by both 2D map overlay and 3D terrain drape.
 * Maps official EEA breakpoints [0, 20, 40, 60, 80, 100, 120] linearly onto [0..1].
 */
export function normalizeEaqi(eaqi: number): number {
  if (!Number.isFinite(eaqi)) return 0;
  return clamp01(eaqi / AQI_EAQI_MAX);
}

export const AQI_COLOR_STOPS: ColorStop[] = [
  { t: 0 / AQI_EAQI_MAX, r: 22, g: 163, b: 74, label: 'Good' },
  { t: 20 / AQI_EAQI_MAX, r: 80, g: 204, b: 170, label: 'Good' },
  { t: 40 / AQI_EAQI_MAX, r: 132, g: 204, b: 22, label: 'Fair' },
  { t: 60 / AQI_EAQI_MAX, r: 250, g: 204, b: 21, label: 'Mod' },
  { t: 80 / AQI_EAQI_MAX, r: 249, g: 115, b: 22, label: 'Poor' },
  { t: 100 / AQI_EAQI_MAX, r: 220, g: 38, b: 38, label: 'V.Poor' },
  { t: 120 / AQI_EAQI_MAX, r: 147, g: 51, b: 234, label: 'Ext.Poor' },
];

export const WIND_COLOR_STOPS: ColorStop[] = [
  { t: 0.0, r: 56, g: 189, b: 248 },
  { t: 0.35, r: 2, g: 132, b: 199 },
  { t: 0.68, r: 13, g: 148, b: 136 },
  { t: 0.88, r: 245, g: 158, b: 11 },
  { t: 1.0, r: 225, g: 29, b: 72 },
];

export const RAINFALL_COLOR_STOPS: ColorStop[] = [
  { t: 0.0, r: 219, g: 234, b: 254 },
  { t: 0.3, r: 96, g: 165, b: 250 },
  { t: 0.6, r: 37, g: 99, b: 235 },
  { t: 0.85, r: 30, g: 64, b: 175 },
  { t: 1.0, r: 79, g: 70, b: 229 },
];

export const GROUNDWATER_COLOR_STOPS: ColorStop[] = [
  { t: 0.0, r: 204, g: 251, b: 241 },
  { t: 0.45, r: 45, g: 212, b: 191 },
  { t: 0.8, r: 13, g: 148, b: 136 },
  { t: 1.0, r: 17, g: 94, b: 89 },
];

export const SOIL_COLOR_STOPS: ColorStop[] = [
  { t: 0.0, r: 217, g: 160, b: 91 }, // sandy / coastal alluvial
  { t: 0.45, r: 180, g: 83, b: 9 }, // red lateritic
  { t: 0.78, r: 120, g: 71, b: 36 }, // medium clay loam
  { t: 1.0, r: 68, g: 47, b: 36 }, // deep black cotton vertisol
];

/** Dedicated separate color ramp for live Open-Meteo 0–1 cm volumetric soil moisture (m³/m³). */
export const SOIL_MOISTURE_COLOR_STOPS: ColorStop[] = [
  { t: 0.0, r: 254, g: 243, b: 199 }, // dry (< 0.08 m³/m³)
  { t: 0.35, r: 125, g: 211, b: 252 }, // low-moderate (~0.16 m³/m³)
  { t: 0.7, r: 14, g: 165, b: 233 }, // moist (~0.30 m³/m³)
  { t: 1.0, r: 3, g: 105, b: 161 }, // saturated (~0.45+ m³/m³)
];

export const MINERALS_COLOR_STOPS: ColorStop[] = [
  { t: 0.0, r: 226, g: 224, b: 216 }, // neutral Deccan Trap Basalt host rock
  { t: 0.38, r: 251, g: 191, b: 36 }, // minor / fringe occurrence
  { t: 0.72, r: 217, g: 119, b: 6 }, // active mineral belt
  { t: 1.0, r: 154, g: 52, b: 18 }, // major core deposit (Coal / Iron / Mn / Bauxite)
];

export const CROPS_COLOR_STOPS: ColorStop[] = [
  { t: 0.0, r: 236, g: 252, b: 203 },
  { t: 0.45, r: 163, g: 230, b: 53 },
  { t: 0.8, r: 101, g: 163, b: 13 },
  { t: 1.0, r: 63, g: 98, b: 18 },
];

export const FOREST_COLOR_STOPS: ColorStop[] = [
  { t: 0.0, r: 220, g: 252, b: 231 },
  { t: 0.45, r: 74, g: 222, b: 128 },
  { t: 0.8, r: 21, g: 128, b: 61 },
  { t: 1.0, r: 20, g: 83, b: 45 },
];

/** Exact Web Mercator normalized Y for latitude in degrees (matches Google Maps EPSG:3857). */
export function latToMercatorY(latDeg: number): number {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, latDeg));
  const rad = (clamped * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

/** Inverse Web Mercator Y -> latitude in degrees. */
export function mercatorYToLat(mercY: number): number {
  return ((2 * Math.atan(Math.exp(mercY)) - Math.PI / 2) * 180) / Math.PI;
}

export function microDetailWeight(zoom: number): number {
  return clamp01((zoom - 7) / 3);
}

export interface ContourSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * Pure Marching-Squares contour segment extractor with linear edge interpolation.
 * Skips any cell containing NaN (e.g., outside Maharashtra / over the Arabian Sea)
 * so iso-lines never draw artificial shoreline borders or ocean artifacts.
 */
export function extractMarchingSquaresSegments(
  grid: Float32Array,
  gw: number,
  gh: number,
  level: number,
  stepPx: number
): ContourSegment[] {
  const segments: ContourSegment[] = [];

  const interp = (a: number, b: number): number => {
    const denom = b - a;
    if (Math.abs(denom) < 1e-6) return 0.5;
    return clamp01((level - a) / denom);
  };

  for (let gy = 0; gy < gh - 1; gy++) {
    const row = gy * gw;
    const nextRow = (gy + 1) * gw;
    for (let gx = 0; gx < gw - 1; gx++) {
      const tl = grid[row + gx];
      const tr = grid[row + gx + 1];
      const br = grid[nextRow + gx + 1];
      const bl = grid[nextRow + gx];

      if (Number.isNaN(tl) || Number.isNaN(tr) || Number.isNaN(br) || Number.isNaN(bl)) {
        continue;
      }

      let mask = 0;
      if (tl >= level) mask |= 8;
      if (tr >= level) mask |= 4;
      if (br >= level) mask |= 2;
      if (bl >= level) mask |= 1;

      if (mask === 0 || mask === 15) continue;

      const x0 = gx * stepPx;
      const y0 = gy * stepPx;

      const topX = x0 + interp(tl, tr) * stepPx;
      const topY = y0;
      const rightX = x0 + stepPx;
      const rightY = y0 + interp(tr, br) * stepPx;
      const bottomX = x0 + interp(bl, br) * stepPx;
      const bottomY = y0 + stepPx;
      const leftX = x0;
      const leftY = y0 + interp(tl, bl) * stepPx;

      switch (mask) {
        case 1:
        case 14:
          segments.push({ x1: leftX, y1: leftY, x2: bottomX, y2: bottomY });
          break;
        case 2:
        case 13:
          segments.push({ x1: bottomX, y1: bottomY, x2: rightX, y2: rightY });
          break;
        case 3:
        case 12:
          segments.push({ x1: leftX, y1: leftY, x2: rightX, y2: rightY });
          break;
        case 4:
        case 11:
          segments.push({ x1: topX, y1: topY, x2: rightX, y2: rightY });
          break;
        case 5: {
          const avg = (tl + tr + br + bl) * 0.25;
          if (avg >= level) {
            segments.push({ x1: leftX, y1: leftY, x2: topX, y2: topY });
            segments.push({ x1: bottomX, y1: bottomY, x2: rightX, y2: rightY });
          } else {
            segments.push({ x1: leftX, y1: leftY, x2: bottomX, y2: bottomY });
            segments.push({ x1: topX, y1: topY, x2: rightX, y2: rightY });
          }
          break;
        }
        case 6:
        case 9:
          segments.push({ x1: topX, y1: topY, x2: bottomX, y2: bottomY });
          break;
        case 7:
        case 8:
          segments.push({ x1: leftX, y1: leftY, x2: topX, y2: topY });
          break;
        case 10: {
          const avg = (tl + tr + br + bl) * 0.25;
          if (avg >= level) {
            segments.push({ x1: topX, y1: topY, x2: rightX, y2: rightY });
            segments.push({ x1: leftX, y1: leftY, x2: bottomX, y2: bottomY });
          } else {
            segments.push({ x1: leftX, y1: leftY, x2: topX, y2: topY });
            segments.push({ x1: bottomX, y1: bottomY, x2: rightX, y2: rightY });
          }
          break;
        }
      }
    }
  }

  return segments;
}

// =========================================================================
// REAL DATA INTERPOLATION HELPERS (Bilinear Live Grids & 36-District IDW)
// =========================================================================

/** Fast squared Euclidean distance in km² at Maharashtra latitudes (~19°N). */
function distSqKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dy = (lat1 - lat2) * 111.32;
  const dx = (lon1 - lon2) * 105.2; // cos(19°) * 111.32
  return dx * dx + dy * dy;
}

/** Exact bilinear interpolation of a numeric field from a real North-to-South, West-to-East LiveSpatialGrid. */
export function bilinearSampleLiveGrid(
  grid: LiveSpatialGrid | null | undefined,
  lat: number,
  lon: number,
  getter: (pt: LiveSpatialGridPoint) => number | null | undefined
): number | null {
  if (!grid || grid.rows < 2 || grid.cols < 2 || grid.points.length < grid.rows * grid.cols) {
    return null;
  }
  const { north, south, west, east } = grid.bounds;
  const latSpan = north - south;
  const lonSpan = east - west;
  if (latSpan <= 1e-6 || lonSpan <= 1e-6) return null;

  const ty = clamp01((north - lat) / latSpan) * (grid.rows - 1);
  const tx = clamp01((lon - west) / lonSpan) * (grid.cols - 1);

  const r0 = Math.min(grid.rows - 2, Math.floor(ty));
  const c0 = Math.min(grid.cols - 2, Math.floor(tx));
  const fy = ty - r0;
  const fx = tx - c0;

  const v00 = getter(grid.points[r0 * grid.cols + c0]);
  const v01 = getter(grid.points[r0 * grid.cols + (c0 + 1)]);
  const v10 = getter(grid.points[(r0 + 1) * grid.cols + c0]);
  const v11 = getter(grid.points[(r0 + 1) * grid.cols + (c0 + 1)]);

  const weights = [
    (1 - fx) * (1 - fy),
    fx * (1 - fy),
    (1 - fx) * fy,
    fx * fy,
  ];
  const vals = [v00, v01, v10, v11];

  let sum = 0;
  let wSum = 0;
  for (let i = 0; i < 4; i++) {
    const v = vals[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      sum += v * weights[i];
      wSum += weights[i];
    }
  }
  return wSum > 0 ? sum / wSum : null;
}

/**
 * Precomputed hydrogeological productivity index per Maharashtra district,
 * derived strictly from the shared `classifyDistrictAquifer()` table used by both 2D and 3D views.
 */
export const DISTRICT_AQUIFER_SCORE: Record<string, number> = Object.fromEntries(
  MH_DISTRICTS.map((d) => [d.id, classifyDistrictAquifer(d.aquifer, d.agro_zone).score])
);

const SOIL_CLASS_INDEX_MAP: Record<SoilClassId, number> = {
  north_konkan_coastal: 0.14,
  eastern_red_yellow: 0.34,
  konkan_lateritic: 0.44,
  sahyadri_loam: 0.56,
  medium_black_regur: 0.74,
  deep_black_vertisol: 0.94,
};

/**
 * Precomputed NBSS&LUP soil taxonomy index [0..1] per Maharashtra district,
 * matched strictly by stable `SoilClassId` (never by substring matching on labels).
 */
export const DISTRICT_SOIL_INDEX: Record<string, number> = Object.fromEntries(
  MH_DISTRICTS.map((d) => {
    const soil = MH_SOIL_BY_DISTRICT[d.id];
    const idx = soil ? SOIL_CLASS_INDEX_MAP[soil.id] : 0.6;
    return [d.id, idx];
  })
);

/** Distance squared in km² from (lat, lon) to the closest segment of Maharashtra's real major rivers. */
function minRiverDistSqKm(lat: number, lon: number): number {
  let best = Infinity;
  for (const river of MH_MAJOR_RIVERS) {
    for (let i = 0; i < river.coords.length - 1; i++) {
      const [aLat, aLon] = river.coords[i];
      const [bLat, bLon] = river.coords[i + 1];
      const dx = bLon - aLon;
      const dy = bLat - aLat;
      const lenSq = dx * dx + dy * dy;
      const t = lenSq > 1e-9 ? clamp01(((lon - aLon) * dx + (lat - aLat) * dy) / lenSq) : 0;
      const pLat = aLat + t * dy;
      const pLon = aLon + t * dx;
      const d2 = distSqKm(lat, lon, pLat, pLon);
      if (d2 < best) best = d2;
    }
  }
  return best;
}

/** Inverse-distance weighting across all 36 real Maharashtra districts (power = 2.6 for crisp regional transitions). */
function idwAcross36Districts(lat: number, lon: number, valueForId: (id: string) => number): number {
  let num = 0;
  let den = 0;
  for (const d of MH_DISTRICTS) {
    const d2 = distSqKm(lat, lon, d.lat, d.lon);
    if (d2 < 4) return valueForId(d.id);
    const w = 1 / Math.pow(d2, 1.35);
    num += valueForId(d.id) * w;
    den += w;
  }
  return den > 0 ? num / den : 0.5;
}

/**
 * Sample regional AQI field at (lat, lon).
 * Uses exact bilinear interpolation of the live 4×4 Open-Meteo CAMS Air Quality grid (~0.4° / ~45 km)
 * when loaded, falling back to the site's CAMS reading without fabricated local highway/forest plumes.
 */
export function sampleAqiField(
  lat: number,
  lon: number,
  profile: AreaProfile,
  _zoom = 12,
  liveGrid?: LiveSpatialGrid | null
): number {
  const liveEaqi =
    liveGrid?.layer === 'aqi'
      ? bilinearSampleLiveGrid(liveGrid, lat, lon, (pt) => pt.eaqi)
      : null;

  const baseEaqi = liveEaqi ?? profile.layers.aqi.value?.eaqi ?? 65;
  return Math.max(0, Math.min(200, baseEaqi));
}

/**
 * Sample 2D meteorological 10m wind velocity vector at (lat, lon).
 * Uses exact bilinear vector (u, v) and gust interpolation from the live 4×4 Open-Meteo 10m wind grid
 * when loaded, falling back to the live site 10m wind telemetry.
 * Pure Open-Meteo speeds with zero synthetic traveling sine gust waves (invariant to `timeSec`).
 */
export function sampleWindVector(
  lat: number,
  lon: number,
  profile: AreaProfile,
  _timeSec: number,
  _zoom = 12,
  liveGrid?: LiveSpatialGrid | null
): { vx: number; vy: number; speedKmh: number; gustFactor: number } {
  let vx: number | null = null;
  let vy: number | null = null;
  let gusts10: number | null = null;

  if (liveGrid?.layer === 'wind') {
    vx = bilinearSampleLiveGrid(liveGrid, lat, lon, (pt) => {
      if (pt.wind_speed_kmh == null || pt.wind_dir_deg == null) return null;
      const rad = (((pt.wind_dir_deg + 180) % 360) * Math.PI) / 180;
      return Math.sin(rad) * pt.wind_speed_kmh;
    });
    vy = bilinearSampleLiveGrid(liveGrid, lat, lon, (pt) => {
      if (pt.wind_speed_kmh == null || pt.wind_dir_deg == null) return null;
      const rad = (((pt.wind_dir_deg + 180) % 360) * Math.PI) / 180;
      return -Math.cos(rad) * pt.wind_speed_kmh; // canvas Y points south
    });
    gusts10 = bilinearSampleLiveGrid(liveGrid, lat, lon, (pt) => pt.wind_gusts_kmh);
  }

  if (vx === null || vy === null) {
    const speed10 = profile.layers.wind.value?.speed_10m_kmh ?? 10;
    const dirDeg = profile.layers.wind.value?.direction_deg ?? 255;
    const rad = (((dirDeg + 180) % 360) * Math.PI) / 180;
    vx = Math.sin(rad) * speed10;
    vy = -Math.cos(rad) * speed10;
    gusts10 = profile.layers.wind.value?.gusts_10m_kmh ?? speed10;
  }

  const baseSpeed = Math.hypot(vx, vy);
  const effGust = Math.max(baseSpeed, gusts10 ?? baseSpeed);
  const gustFactor = clamp01((effGust - baseSpeed) / 14);

  return {
    vx,
    vy,
    speedKmh: baseSpeed,
    gustFactor,
  };
}

/**
 * Sample REAL regional rainfall (mm/yr) at (lat, lon).
 * Uses real 36-district IMD 30-year annual rainfall normals across Maharashtra, anchored to the live
 * NASA POWER reading at the active site and boosted by any real live Open-Meteo precipitation in the grid.
 */
export function sampleRainfallField(
  lat: number,
  lon: number,
  profile: AreaProfile,
  _zoom = 12,
  liveGrid?: LiveSpatialGrid | null
): number {
  const idwNormal = idwAcross36Districts(lat, lon, (id) => MH_DISTRICT_RAINFALL_MM[id] ?? 1000);

  // Anchor smoothly to the live NASA POWER reading at profile.place so the inspected site matches exactly
  const liveAnnual = profile.layers.rainfall.value?.annual_mm;
  let anchored = idwNormal;
  if (typeof liveAnnual === 'number' && Number.isFinite(liveAnnual)) {
    const siteIdw = idwAcross36Districts(
      profile.place.lat,
      profile.place.lon,
      (id) => MH_DISTRICT_RAINFALL_MM[id] ?? 1000
    );
    const d2 = distSqKm(lat, lon, profile.place.lat, profile.place.lon);
    const blend = Math.exp(-d2 / (38 * 38));
    anchored = idwNormal + (liveAnnual - siteIdw) * blend;
  }

  // Keep annual climatology strictly in mm/yr; instantaneous live precipitation (precip_mm_per_hr)
  // is sampled separately via sampleLivePrecipMmPerHr() so mm/hr is never mixed into annual mm/yr.
  void liveGrid;
  return Math.max(350, Math.min(3800, anchored));
}

/** Sample instantaneous live precipitation rate in mm/hr from an Open-Meteo spatial grid. */
export function sampleLivePrecipMmPerHr(
  lat: number,
  lon: number,
  liveGrid?: LiveSpatialGrid | null
): number | null {
  if (liveGrid?.layer !== 'rainfall') return null;
  return bilinearSampleLiveGrid(liveGrid, lat, lon, (pt) => pt.precip_mm_per_hr);
}

/**
 * Sample live Open-Meteo 0–1 cm soil moisture (m³/m³) separately from soil taxonomy.
 * Returns `null` outside Maharashtra or when live soil moisture data is unavailable.
 */
export function sampleSoilMoistureField(
  lat: number,
  lon: number,
  profile: AreaProfile,
  liveGrid?: LiveSpatialGrid | null
): number | null {
  if (!isPointInMaharashtra(lat, lon)) return null;
  if (liveGrid?.layer === 'soil') {
    const sm = bilinearSampleLiveGrid(liveGrid, lat, lon, (pt) => pt.soil_moisture);
    if (sm !== null) return Math.max(0, Math.min(0.6, sm));
  }
  const siteMoisture = profile.layers.soil.value?.moisture_m3_m3;
  if (typeof siteMoisture === 'number' && Number.isFinite(siteMoisture)) {
    return Math.max(0, Math.min(0.6, siteMoisture));
  }
  return null;
}

/** Ray-casting point-in-polygon check for real OSM closed [lat, lon] forest polygons. */
function isPointInLatLonPolygon(
  lat: number,
  lon: number,
  ring: ReadonlyArray<readonly [number, number]>
): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const yi = ring[i][0];
    const xi = ring[i][1];
    const yj = ring[j][0];
    const xj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Sample terrestrial scalar field [0..1] clipped strictly to Maharashtra's real boundary polygon.
 * Returns `null` outside Maharashtra (zero ocean bleed) and `null` for forest outside real OSM polygons.
 */
export function sampleRealTerrestrialField(
  layer: Exclude<LayerId, 'aqi' | 'wind' | 'rainfall' | 'infra' | 'surface_water'>,
  lat: number,
  lon: number,
  profile: AreaProfile,
  _liveGrid?: LiveSpatialGrid | null
): number | null {
  if (!isPointInMaharashtra(lat, lon)) {
    return null;
  }

  if (layer === 'minerals') {
    // Documented DGM / IBM / GSI deposit locations with approximate footprint radii.
    // Baseline 0.05 = Deccan Trap Basalt host rock (no major metallic belt).
    let maxIntensity = 0.05;
    for (const dep of MH_MINERAL_DEPOSITS) {
      const d2 = distSqKm(lat, lon, dep.lat, dep.lon);
      const r2 = dep.radiusKm * dep.radiusKm;
      if (d2 > r2 * 4.5) continue;
      const peak = dep.tier === 'major' ? 0.96 : 0.66;
      const val = peak * Math.exp(-d2 / (r2 * 1.15));
      if (val > maxIntensity) maxIntensity = val;
    }

    return clamp01(maxIntensity);
  }

  if (layer === 'groundwater') {
    // 36-District CGWB/GSDA Aquifer Classification Index (IDW) + WRD Rivers & Reservoirs recharge proximity
    const baseAq = idwAcross36Districts(lat, lon, (id) => DISTRICT_AQUIFER_SCORE[id] ?? 0.44);
    const riverDist2 = minRiverDistSqKm(lat, lon);
    const riverBoost = 0.24 * Math.exp(-riverDist2 / (18 * 18));

    let reservoirBoost = 0;
    for (const wb of MH_WATER_BODIES) {
      const d2 = distSqKm(lat, lon, wb.lat, wb.lon);
      const r2 = wb.radiusKm * wb.radiusKm;
      if (d2 < r2 * 4) {
        reservoirBoost = Math.max(reservoirBoost, 0.22 * Math.exp(-d2 / r2));
      }
    }
    for (const m of profile.markers) {
      if (m.layer === 'surface_water') {
        const d2 = distSqKm(lat, lon, m.lat, m.lon);
        reservoirBoost = Math.max(reservoirBoost, 0.20 * Math.exp(-d2 / 14));
      }
    }
    return clamp01(baseAq * 0.78 + riverBoost + reservoirBoost);
  }

  if (layer === 'soil') {
    // 100% deterministic 36-district NBSS&LUP soil taxonomy (IDW); never mutated by live soil moisture.
    // Live Open-Meteo 0–1 cm soil moisture is rendered as a separate toggleable channel via sampleSoilMoistureField().
    return idwAcross36Districts(lat, lon, (id) => DISTRICT_SOIL_INDEX[id] ?? 0.6);
  }

  if (layer === 'crops') {
    // Derived heuristic agro-climatic index from IMD district rainfall normals, NBSS&LUP soil & river proximity
    const rainMm = idwAcross36Districts(lat, lon, (id) => MH_DISTRICT_RAINFALL_MM[id] ?? 950);
    const soilClay = idwAcross36Districts(lat, lon, (id) => DISTRICT_SOIL_INDEX[id] ?? 0.6);
    const riverDist2 = minRiverDistSqKm(lat, lon);
    const irrigBoost = 0.26 * Math.exp(-riverDist2 / (22 * 22));
    const rainSuit = clamp01((rainMm - 420) / 1450);
    const score = 0.22 + rainSuit * 0.36 + soilClay * 0.22 + irrigBoost;
    return clamp01(score);
  }

  // forest: ONLY real closed OSM forest/park/protected_area polygons (no synthetic circular Gaussian blobs or Ghats strip!)
  const forestFeatures = profile.layers.forest.value?.features ?? [];
  for (const f of forestFeatures) {
    if (f.geometry && f.geometry.length >= 3 && isPointInLatLonPolygon(lat, lon, f.geometry)) {
      return f.category === 'protected_area' ? 0.95 : 0.82;
    }
  }
  for (const m of profile.markers) {
    if (
      m.layer === 'forest' &&
      m.geometry &&
      m.geometry.length >= 3 &&
      isPointInLatLonPolygon(lat, lon, m.geometry)
    ) {
      return m.category === 'protected_area' ? 0.95 : 0.82;
    }
  }
  return null;
}

/**
 * Backward-compatible wrapper returning [0..1] (0 outside Maharashtra) for unit tests & 3D terrain drape.
 */
export function sampleRegionalScalarField(
  layer: Exclude<LayerId, 'aqi' | 'wind' | 'rainfall' | 'infra' | 'surface_water'>,
  lat: number,
  lon: number,
  profile: AreaProfile,
  _zoom = 12,
  liveGrid?: LiveSpatialGrid | null
): number {
  const val = sampleRealTerrestrialField(layer, lat, lon, profile, liveGrid);
  return val === null ? 0 : val;
}

/** Dynamic color-scale legend specification for the bottom-left map legend bar with live data provenance. */
export function getLayerLegendScale(
  layer: LayerId,
  profile: AreaProfile,
  liveGrid?: LiveSpatialGrid | null
): LayerLegendScale {
  switch (layer) {
    case 'aqi': {
      const v = profile.layers.aqi.value;
      const isLive = liveGrid?.layer === 'aqi' && liveGrid.live;
      return {
        title: `Modeled CAMS AQI Grid${v?.eaqi !== null && v?.eaqi !== undefined ? ` · ${v.eaqi} ${v.status_label}` : ''}`,
        unit: 'EAQI',
        cssGradient:
          'linear-gradient(90deg, #16a34a 0%, #50ccaa 16.7%, #84cc16 33.3%, #facc15 50%, #f97316 66.7%, #dc2626 83.3%, #9333ea 100%)',
        ticks: ['0 Good', '20', '40 Fair', '60 Mod', '80 Poor', '100 V.Poor', '120+'],
        description: 'CAMS Global ~0.4° (~45 km); local variation not resolved.',
        dataSource: isLive
          ? liveGrid.source
          : 'Open-Meteo CAMS Air Quality (modeled ~45 km grid)',
      };
    }
    case 'wind': {
      const v = profile.layers.wind.value;
      const isLive = liveGrid?.layer === 'wind' && liveGrid.live;
      return {
        title: `Open-Meteo 10m Wind${v?.speed_10m_kmh != null ? ` · ${v.speed_10m_kmh} km/h (gusts ${v.gusts_10m_kmh ?? '—'} km/h)` : ''}`,
        unit: 'km/h',
        cssGradient:
          'linear-gradient(90deg, #38bdf8 0%, #0284c7 35%, #0d9488 68%, #f59e0b 88%, #e11d48 100%)',
        ticks: ['0 Calm', '10 Breeze', '20 Brisk', '30 Gust', '40+ km/h'],
        description: 'Bilinear 10m wind streamlines & barbs in km/h (NASA POWER 30-yr mean also in km/h)',
        dataSource: isLive
          ? liveGrid.source
          : 'Open-Meteo 10m Wind + NASA POWER Climatology (km/h)',
      };
    }
    case 'rainfall': {
      const v = profile.layers.rainfall.value;
      const isLive = liveGrid?.layer === 'rainfall' && liveGrid.live;
      return {
        title: `IMD 1971–2020 (50-yr) District Rainfall${v ? ` · ${v.annual_mm} mm/yr` : ''}`,
        unit: 'mm/yr',
        cssGradient:
          'linear-gradient(90deg, #dbeafe 0%, #60a5fa 30%, #2563eb 60%, #1e40af 85%, #4f46e5 100%)',
        ticks: ['500', '1000', '1800', '2600', '3400+ mm'],
        description:
          'IMD 1971–2020 (50-yr) district LPA · district-scale interpolation (IDW); live mm/h shown separately',
        dataSource: isLive
          ? liveGrid.source
          : 'IMD 1971–2020 (50-yr) District LPA + NASA POWER Climatology',
      };
    }
    case 'groundwater':
      return {
        title: 'Aquifer Classification (No live telemetry)',
        unit: 'Index',
        cssGradient:
          'linear-gradient(90deg, #ccfbf1 0%, #2dd4bf 45%, #0d9488 80%, #115e59 100%)',
        ticks: ['Scarcity', 'Basalt/Saline', 'Gondwana/Laterite', 'Fresh Alluvial'],
        description:
          'No live well telemetry · 36-district CGWB/GSDA aquifer index · district-scale interpolation (IDW)',
        dataSource: 'CGWB / GSDA 36-District Aquifer Atlas (no live well telemetry)',
      };
    case 'minerals':
      return {
        title: 'District Mineral Belts & Deposit Sites',
        unit: 'Belt',
        cssGradient:
          'linear-gradient(90deg, #e2e0d8 0%, #fbbf24 38%, #d97706 72%, #9a3412 100%)',
        ticks: ['Basalt Host', 'Minor Occur.', 'Mineral Belt', 'Core Deposit'],
        description:
          'Cited DGM/IBM/GSI deposit locations with approximate footprint radii (district-scale reference)',
        dataSource: `DGM Maharashtra / IBM / GSI Atlas (${MH_MINERAL_DEPOSITS.length} cited sites)`,
      };
    case 'soil': {
      const isLive = liveGrid?.layer === 'soil' && liveGrid.live;
      return {
        title: 'NBSS&LUP District Soil Taxonomy',
        unit: 'Class',
        cssGradient:
          'linear-gradient(90deg, #d9a05b 0%, #b45309 45%, #784724 78%, #442f24 100%)',
        ticks: ['Coastal Alluv.', 'Lateritic', 'Medium Regur', 'Black Vertisol'],
        description:
          '36-district NBSS&LUP taxonomy · district-scale interpolation (IDW); toggle Soil Moisture separately',
        dataSource: isLive
          ? 'NBSS&LUP 36-District Taxonomy (IDW) + Optional Open-Meteo 0–1 cm Moisture'
          : 'NBSS&LUP / ICAR 36-District Soil Atlas (district-scale IDW)',
      };
    }
    case 'crops':
      return {
        title: 'Inferred Agro-Climatic Suitability Index',
        unit: 'Inferred',
        cssGradient:
          'linear-gradient(90deg, #ecfccb 0%, #a3e635 45%, #65a30d 80%, #3f6212 100%)',
        ticks: ['Scarcity', 'Dryland', 'Assured Zone', 'Irrigated Basin'],
        description:
          'Derived heuristic index from IMD district rainfall, NBSS&LUP soil & river proximity (inferred)',
        dataSource: 'Heuristic index (IMD LPA + NBSS&LUP Soil + WRD Rivers)',
      };
    case 'forest':
      return {
        title: 'OSM Forest Polygons & Bhuvan LULC',
        unit: 'Mapped',
        cssGradient:
          'linear-gradient(90deg, #dcfce7 0%, #4ade80 45%, #15803d 80%, #14532d 100%)',
        ticks: ['OSM Wood', 'Park', 'Protected Area', 'Reserve Point'],
        description:
          'OSM forest/park polygons & ISRO Bhuvan 1:50K LULC WMS · reserve markers show point locations only',
        dataSource: `OSM Overpass Polygons + Bhuvan LULC WMS + ${MH_FOREST_RESERVES.length} Reserve Points`,
      };
    case 'surface_water':
      return {
        title: 'OSM Waterways & WRD River Atlas',
        unit: 'Hydrology',
        cssGradient:
          'linear-gradient(90deg, #e0f2fe 0%, #38bdf8 50%, #0369a1 100%)',
        ticks: ['Stream / Canal', 'Major River', 'Lake / Reservoir'],
        description:
          'OSM mapped waterway geometries (out geom) + WRD major river polylines & reservoir points',
        dataSource: `OSM Overpass (out geom) + WRD Atlas (${MH_WATER_BODIES.length} reservoirs, ${MH_MAJOR_RIVERS.length} rivers)`,
      };
    case 'infra':
      return {
        title: 'OSM Mapped Civic & Highway Geometry',
        unit: 'OSM',
        cssGradient:
          'linear-gradient(90deg, #e0e7ff 0%, #6366f1 55%, #3730a3 100%)',
        ticks: ['Highway', 'Rail / Substation', 'Hospital / Industrial'],
        description:
          'OpenStreetMap mapped public highways, railways, hospitals, substations & industrial zones',
        dataSource: 'OpenStreetMap Overpass API (mapped geometries only)',
      };
  }
}

/**
 * Pure fetch deduplicator + bounded cache for viewport spatial grid requests.
 * Always clears activeKey in `finally` so aborted, non-OK, or rejected fetches
 * never permanently wedge subsequent retries for the same quantized viewport.
 */
export class SpatialGridFetchGuard {
  private readonly cache = new Map<string, LiveSpatialGrid>();
  private readonly maxCacheEntries: number;
  private activeKey = '';
  private controller: AbortController | null = null;
  private destroyed = false;

  constructor(maxCacheEntries = 24) {
    this.maxCacheEntries = maxCacheEntries;
  }

  getActiveKey(): string {
    return this.activeKey;
  }

  getCached(key: string): LiveSpatialGrid | undefined {
    return this.cache.get(key);
  }

  request(
    key: string,
    fetcher: (signal: AbortSignal) => Promise<LiveSpatialGrid | null>,
    onResult: (grid: LiveSpatialGrid, fromCache: boolean) => void
  ): Promise<void> | null {
    if (this.destroyed) return null;

    const cached = this.cache.get(key);
    if (cached) {
      onResult(cached, true);
      return null;
    }

    if (this.activeKey === key) {
      return null;
    }

    if (this.controller) {
      this.controller.abort();
    }

    const controller = new AbortController();
    this.controller = controller;
    this.activeKey = key;

    let fetchPromise: Promise<LiveSpatialGrid | null>;
    try {
      fetchPromise = fetcher(controller.signal);
    } catch (err) {
      fetchPromise = Promise.reject(err);
    }

    return fetchPromise
      .then((grid) => {
        if (
          this.destroyed ||
          controller.signal.aborted ||
          !grid ||
          !Array.isArray(grid.points) ||
          grid.points.length < 4
        ) {
          return;
        }
        this.cache.set(key, grid);
        if (this.cache.size > this.maxCacheEntries) {
          const oldestKey = this.cache.keys().next().value;
          if (oldestKey) this.cache.delete(oldestKey);
        }
        onResult(grid, false);
      })
      .catch(() => {
        // Ignore aborts / transient network errors; finally clears activeKey so retries work.
      })
      .finally(() => {
        if (this.activeKey === key) {
          this.activeKey = '';
        }
        if (this.controller === controller) {
          this.controller = null;
        }
      });
  }

  destroy(): void {
    this.destroyed = true;
    if (this.controller) {
      this.controller.abort();
      this.controller = null;
    }
    this.activeKey = '';
  }
}

