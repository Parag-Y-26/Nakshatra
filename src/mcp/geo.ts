import mhDistrictBoundaries from './data/mhDistrictBoundaries.json';
import { DISTRICT_ALIASES, MH_DISTRICTS, type DistrictRecord } from './data/mhDistricts';

export const MH_BOUNDS = {
  south: 15.6,
  west: 72.6,
  north: 22.1,
  east: 80.95,
} as const;

export type GeoPosition = readonly [number, number];
export type GeoLinearRing = readonly GeoPosition[];
export type GeoPolygonCoords = readonly GeoLinearRing[];

export interface DistrictGeoPolygon {
  type: 'Polygon';
  coordinates: GeoPolygonCoords;
}

export interface DistrictGeoMultiPolygon {
  type: 'MultiPolygon';
  coordinates: GeoPolygonCoords[];
}

export type DistrictGeometry = DistrictGeoPolygon | DistrictGeoMultiPolygon;

export interface IndexedDistrictBoundary {
  id: string;
  name: string;
  district: DistrictRecord;
  bbox: [number, number, number, number]; // [minLon, minLat, maxLon, maxLat]
  centroid_lat: number;
  centroid_lon: number;
  geometry: DistrictGeometry;
}

const DISTRICT_BY_ID = new Map<string, DistrictRecord>(MH_DISTRICTS.map((d) => [d.id, d]));

interface BoundaryJsonFeature {
  properties: {
    id: string;
    name: string;
    bbox: [number, number, number, number];
    centroid_lat: number;
    centroid_lon: number;
  };
  geometry: DistrictGeometry;
}

interface BoundaryJsonCollection {
  metadata: {
    source: string;
    license: string;
    retrieved_at: string;
    district_count: number;
  };
  features: BoundaryJsonFeature[];
}

const RAW_BOUNDARIES = mhDistrictBoundaries as unknown as BoundaryJsonCollection;

export const MH_BOUNDARY_METADATA = RAW_BOUNDARIES.metadata;

export const MH_DISTRICT_BOUNDARIES: ReadonlyArray<IndexedDistrictBoundary> = RAW_BOUNDARIES.features
  .map((f) => {
    const district = DISTRICT_BY_ID.get(f.properties.id);
    if (!district) return null;
    return {
      id: f.properties.id,
      name: f.properties.name,
      district,
      bbox: f.properties.bbox,
      centroid_lat: f.properties.centroid_lat,
      centroid_lon: f.properties.centroid_lon,
      geometry: f.geometry,
    };
  })
  .filter((x): x is IndexedDistrictBoundary => x !== null);

/** Global bounding box across all 36 Maharashtra district polygons [minLon, minLat, maxLon, maxLat]. */
const MH_UNION_BBOX: [number, number, number, number] = MH_DISTRICT_BOUNDARIES.reduce(
  (acc, b) => [
    Math.min(acc[0], b.bbox[0]),
    Math.min(acc[1], b.bbox[1]),
    Math.max(acc[2], b.bbox[2]),
    Math.max(acc[3], b.bbox[3]),
  ],
  [Infinity, Infinity, -Infinity, -Infinity]
);

/** Check whether point (lon, lat) lies on segment (x1,y1)-(x2,y2) within epsilon. */
function pointOnSegment(
  lon: number,
  lat: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): boolean {
  const eps = 1e-10;
  const cross = (lat - y1) * (x2 - x1) - (lon - x1) * (y2 - y1);
  if (Math.abs(cross) > eps) return false;
  const minX = Math.min(x1, x2) - eps;
  const maxX = Math.max(x1, x2) + eps;
  const minY = Math.min(y1, y2) - eps;
  const maxY = Math.max(y1, y2) + eps;
  return lon >= minX && lon <= maxX && lat >= minY && lat <= maxY;
}

/** Ray-casting point-in-ring test (inclusive of boundary edges). */
export function pointInRing(lon: number, lat: number, ring: ReadonlyArray<GeoPosition>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    if (pointOnSegment(lon, lat, xi, yi, xj, yj)) {
      return true;
    }
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Point-in-polygon test supporting GeoJSON Polygon and MultiPolygon geometries with interior holes.
 * A point is inside a polygon if it is inside the exterior ring (index 0) and outside all hole rings (index 1+).
 */
export function pointInPolygon(lat: number, lon: number, geometry: DistrictGeometry): boolean {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  for (const rings of polygons) {
    if (rings.length === 0) continue;
    if (!pointInRing(lon, lat, rings[0])) continue;
    let inHole = false;
    for (let h = 1; h < rings.length; h++) {
      if (pointInRing(lon, lat, rings[h])) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

/** Konkan coastal districts bordering the Arabian Sea (eligible for nearshore coastal snap). */
const KONKAN_COASTAL_DISTRICTS = new Set([
  'palghar',
  'thane',
  'mumbai_suburban',
  'mumbai_city',
  'raigad',
  'ratnagiri',
  'sindhudurg',
]);

/** Default simplification tolerance along shared land borders (km). */
const LAND_BORDER_SNAP_KM = 0.75;
/** Default nearshore fallback distance west of the Konkan Arabian Sea coastline (km). */
const COASTAL_NEARSHORE_SNAP_KM = 15;
/** Coastal latitude window strictly between Goa's north border and Gujarat/Daman's south border. */
const KONKAN_COAST_MIN_LAT = 15.72;
const KONKAN_COAST_MAX_LAT = 20.15;

export interface DistrictResolutionResult {
  district: DistrictRecord;
  method: 'polygon' | 'nearest_edge';
  distance_km: number;
}

export interface ResolveDistrictOptions {
  /** Max nearshore coastal snap west of Konkan coastline (km). Defaults to 15. */
  coastalSnapKm?: number;
  /** Max land-border simplification snap (km). Defaults to 0.75. */
  landBorderSnapKm?: number;
}

interface ClosestSegmentHit {
  distKm: number;
  closestLon: number;
  closestLat: number;
}

/**
 * Compute shortest distance from (lat, lon) to any boundary edge segment of a district geometry,
 * using equirectangular bbox pruning for speed and haversine verification for the winning segment.
 */
function nearestEdgeOnGeometry(
  lat: number,
  lon: number,
  geometry: DistrictGeometry,
  maxDistKm: number,
  cosLat: number
): ClosestSegmentHit | null {
  const maxDegLat = maxDistKm / 110.5;
  const maxDegLon = maxDegLat / cosLat;
  const kmPerDegLat = 111.32;
  const kmPerDegLon = 111.32 * cosLat;

  let bestSqKm = maxDistKm * maxDistKm;
  let bestLon = 0;
  let bestLat = 0;
  let found = false;

  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  for (const rings of polygons) {
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const ax = ring[j][0];
        const ay = ring[j][1];
        const bx = ring[i][0];
        const by = ring[i][1];

        // Fast segment bbox reject
        if (
          lon < (ax < bx ? ax : bx) - maxDegLon ||
          lon > (ax > bx ? ax : bx) + maxDegLon ||
          lat < (ay < by ? ay : by) - maxDegLat ||
          lat > (ay > by ? ay : by) + maxDegLat
        ) {
          continue;
        }

        const dx = (bx - ax) * kmPerDegLon;
        const dy = (by - ay) * kmPerDegLat;
        const px = (lon - ax) * kmPerDegLon;
        const py = (lat - ay) * kmPerDegLat;

        const lenSq = dx * dx + dy * dy;
        let t = 0;
        if (lenSq > 0) {
          t = (px * dx + py * dy) / lenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
        }

        const rx = px - t * dx;
        const ry = py - t * dy;
        const distSq = rx * rx + ry * ry;
        if (distSq <= bestSqKm) {
          bestSqKm = distSq;
          bestLon = ax + t * (bx - ax);
          bestLat = ay + t * (by - ay);
          found = true;
        }
      }
    }
  }

  if (!found) return null;
  const distKm = haversineKm(lat, lon, bestLat, bestLon);
  if (distKm > maxDistKm) return null;
  return { distKm, closestLon: bestLon, closestLat: bestLat };
}

/**
 * Resolve the Maharashtra district containing (lat, lon):
 * 1. Bounding-box precheck + exact GeoJSON Polygon/MultiPolygon inclusion (respecting interior holes).
 * 2. If no polygon hit, fall back to nearest boundary edge distance (NOT centroid):
 *    - Within `landBorderSnapKm` (default 0.75 km) on any state boundary to absorb polygon simplification
 *      jitter on border-straddling features (e.g. Totladoh Dam, Gateway of India) without snapping
 *      neighbouring out-of-state towns (Nipani, Burhanpur, Belagavi, Adilabad, Silvassa, Vapi).
 *    - Within `coastalSnapKm` (default 15 km) strictly west of the Konkan Arabian Sea coastline
 *      (15.72°–20.15°N) for nearshore coastal points, piers, and islands.
 * 3. Otherwise return `null` (outside Maharashtra).
 */
export function resolveDistrict(
  lat: number,
  lon: number,
  options?: ResolveDistrictOptions
): DistrictResolutionResult | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const landSnapKm = Math.max(0, options?.landBorderSnapKm ?? LAND_BORDER_SNAP_KM);
  const coastalSnapKm = Math.max(landSnapKm, options?.coastalSnapKm ?? COASTAL_NEARSHORE_SNAP_KM);
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const outerPadLat = coastalSnapKm / 110.5;
  const outerPadLon = outerPadLat / cosLat;

  if (
    lon < MH_UNION_BBOX[0] - outerPadLon ||
    lon > MH_UNION_BBOX[2] + outerPadLon ||
    lat < MH_UNION_BBOX[1] - outerPadLat ||
    lat > MH_UNION_BBOX[3] + outerPadLat
  ) {
    return null;
  }

  // Stage 1: Exact point-in-polygon with per-district bbox precheck
  if (
    lon >= MH_UNION_BBOX[0] &&
    lon <= MH_UNION_BBOX[2] &&
    lat >= MH_UNION_BBOX[1] &&
    lat <= MH_UNION_BBOX[3]
  ) {
    for (const entry of MH_DISTRICT_BOUNDARIES) {
      const [minLon, minLat, maxLon, maxLat] = entry.bbox;
      if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) continue;
      if (pointInPolygon(lat, lon, entry.geometry)) {
        return { district: entry.district, method: 'polygon', distance_km: 0 };
      }
    }
  }

  // Stage 2: Nearest-edge-distance fallback (NOT centroid)
  if (coastalSnapKm <= 0) return null;

  const inKonkanLatBand = lat >= KONKAN_COAST_MIN_LAT && lat <= KONKAN_COAST_MAX_LAT;
  let bestDistrict: DistrictRecord | null = null;
  let bestDistKm = Infinity;

  for (const entry of MH_DISTRICT_BOUNDARIES) {
    const canCoastalSnap =
      inKonkanLatBand && coastalSnapKm > landSnapKm && KONKAN_COASTAL_DISTRICTS.has(entry.id);
    const maxSnapForDistrict = canCoastalSnap ? coastalSnapKm : landSnapKm;
    if (maxSnapForDistrict <= 0) continue;

    const searchKm = Math.min(maxSnapForDistrict, bestDistKm);
    const padLat = searchKm / 110.5;
    const padLon = padLat / cosLat;
    const [minLon, minLat, maxLon, maxLat] = entry.bbox;
    if (
      lon < minLon - padLon ||
      lon > maxLon + padLon ||
      lat < minLat - padLat ||
      lat > maxLat + padLat
    ) {
      continue;
    }

    const hit = nearestEdgeOnGeometry(lat, lon, entry.geometry, searchKm, cosLat);
    if (!hit) continue;

    // Points beyond the tight land-border simplification tolerance are accepted ONLY when
    // strictly west of the Konkan Arabian Sea coastline (never inland into neighbouring states).
    if (hit.distKm > landSnapKm && (!canCoastalSnap || lon >= hit.closestLon)) {
      continue;
    }

    if (hit.distKm < bestDistKm) {
      bestDistKm = hit.distKm;
      bestDistrict = entry.district;
    }
  }

  if (!bestDistrict) return null;
  return {
    district: bestDistrict,
    method: 'nearest_edge',
    distance_km: Number(bestDistKm.toFixed(2)),
  };
}

/**
 * Backward-compatible alias for `resolveDistrict(lat, lon)`.
 */
export function resolveDistrictByPoint(
  lat: number,
  lon: number
): DistrictResolutionResult | null {
  return resolveDistrict(lat, lon);
}

/**
 * Exact Maharashtra land-membership check backed by the union of all 36 ADM2 district polygons
 * plus a tight 0.75 km boundary-simplification tolerance (with zero offshore Arabian Sea bleed).
 */
export function isPointInMaharashtra(lat: number, lon: number): boolean {
  return resolveDistrict(lat, lon, { coastalSnapKm: LAND_BORDER_SNAP_KM }) !== null;
}

/**
 * Check whether coordinates fall inside Maharashtra's real 36-district union polygon.
 */
export function isWithinMaharashtraBounds(lat: number, lon: number): boolean {
  return isPointInMaharashtra(lat, lon);
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371.0088;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function roundCoord(value: number, decimals = 5): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Compute [south, west, north, east] bounding box around a point for a radius in km. */
export function computeBbox(
  lat: number,
  lon: number,
  radiusKm: number
): [number, number, number, number] {
  const safeR = Math.max(0.25, Math.min(50, radiusKm));
  const dLat = safeR / 111.32;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const dLon = safeR / (111.32 * cosLat);
  return [
    Number((lat - dLat).toFixed(5)),
    Number((lon - dLon).toFixed(5)),
    Number((lat + dLat).toFixed(5)),
    Number((lon + dLon).toFixed(5)),
  ];
}

export const computeBoundingBox = computeBbox;

/** Build a 5-point elevation stencil (center, N, S, E, W) at offsetMeters (default 500 m). */
export function buildFivePointStencil(
  lat: number,
  lon: number,
  offsetMeters = 500
): Array<{ label: 'center' | 'north' | 'south' | 'east' | 'west'; lat: number; lon: number }> {
  const dLat = offsetMeters / 111320;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const dLon = offsetMeters / (111320 * cosLat);
  return [
    { label: 'center', lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)) },
    { label: 'north', lat: Number((lat + dLat).toFixed(5)), lon: Number(lon.toFixed(5)) },
    { label: 'south', lat: Number((lat - dLat).toFixed(5)), lon: Number(lon.toFixed(5)) },
    { label: 'east', lat: Number(lat.toFixed(5)), lon: Number((lon + dLon).toFixed(5)) },
    { label: 'west', lat: Number(lat.toFixed(5)), lon: Number((lon - dLon).toFixed(5)) },
  ];
}

export function aspectToCardinal(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const norm = ((deg % 360) + 360) % 360;
  return dirs[Math.round(norm / 45) % 8];
}

/**
 * Compute Horn-like central-difference terrain slope (degrees), aspect (degrees clockwise from N),
 * and local relief from the 5-point elevation stencil [center, north, south, east, west].
 */
export function computeSlopeAspectFromStencil(
  elevations: [number, number, number, number, number],
  offsetMeters = 500
): {
  elevation_m: number;
  slope_deg: number;
  aspect_deg: number;
  aspect_cardinal: string;
  relief_m: number;
} {
  const [center, north, south, east, west] = elevations;
  const dzDy = (north - south) / (2 * offsetMeters); // +north
  const dzDx = (east - west) / (2 * offsetMeters); // +east
  const gradient = Math.hypot(dzDx, dzDy);
  const slopeDeg = (Math.atan(gradient) * 180) / Math.PI;

  // Downhill direction vector is (-dzDx, -dzDy). Clockwise angle from North (+y): atan2(-dzDx, -dzDy)
  let aspectDeg = (Math.atan2(-dzDx, -dzDy) * 180) / Math.PI;
  if (aspectDeg < 0) aspectDeg += 360;
  if (gradient < 1e-6) aspectDeg = 0;

  const relief = Math.max(...elevations) - Math.min(...elevations);

  return {
    elevation_m: Number(center.toFixed(1)),
    slope_deg: Number(slopeDeg.toFixed(1)),
    aspect_deg: Number(aspectDeg.toFixed(1)),
    aspect_cardinal: aspectToCardinal(aspectDeg),
    relief_m: Number(relief.toFixed(1)),
  };
}

export function computeSlopeAndAspect(
  center: number,
  north: number,
  south: number,
  east: number,
  west: number,
  offsetMeters = 500
): {
  slope_deg: number;
  aspect_deg: number;
  aspect_cardinal: string;
  relief_m: number;
} {
  const res = computeSlopeAspectFromStencil([center, north, south, east, west], offsetMeters);
  return {
    slope_deg: res.slope_deg,
    aspect_deg: res.aspect_deg,
    aspect_cardinal: res.aspect_cardinal,
    relief_m: res.relief_m,
  };
}

/**
 * Maharashtra India Post PIN code prefixes:
 * 400xxx–402xxx (Mumbai, Thane, Palghar, Raigad) and 410xxx–445xxx (rest of Maharashtra).
 * Excludes Goa (403xxx) and Madhya Pradesh / Chhattisgarh (450xxx–499xxx).
 */
export const MAHARASHTRA_PIN_REGEX = /^(40[0-2]|4[1-4]\d)\d{3}$/;

export function isMaharashtraPinCode(input: string): boolean {
  return MAHARASHTRA_PIN_REGEX.test(input.trim());
}

/** Parse user input as lat,lon coordinates, 6-digit Maharashtra PIN code, or free-text place name. */
export function parsePlaceOrCoords(
  input: string
):
  | { kind: 'coords'; lat: number; lon: number }
  | { kind: 'pin'; pin: string }
  | { kind: 'place'; query: string } {
  const trimmed = input.trim();

  // Check Maharashtra 6-digit PIN code (400-402, 410-445)
  if (MAHARASHTRA_PIN_REGEX.test(trimmed)) {
    return { kind: 'pin', pin: trimmed };
  }

  // Check coordinate pair: "18.76363, 73.45275" or "18.76363 73.45275"
  const coordMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (coordMatch) {
    const lat = Number(coordMatch[1]);
    const lon = Number(coordMatch[2]);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { kind: 'coords', lat, lon };
    }
  }

  return { kind: 'place', query: trimmed };
}

export function normalizeDistrictKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\bdistrict\b/g, '')
    .replace(/\bdivision\b/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface DistrictNameCandidate {
  term: string;
  regex: RegExp;
  district: DistrictRecord;
}

const EXACT_NAME_LOOKUP = new Map<string, DistrictRecord>();
const WORD_BOUNDARY_CANDIDATES: DistrictNameCandidate[] = [];

{
  const seenTerms = new Set<string>();
  const addCandidate = (term: string, district: DistrictRecord) => {
    const clean = term.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!clean || seenTerms.has(clean)) return;
    seenTerms.add(clean);
    WORD_BOUNDARY_CANDIDATES.push({
      term: clean,
      regex: new RegExp(`(?:^|[^a-z0-9])${escapeRegex(clean)}(?:$|[^a-z0-9])`, 'i'),
      district,
    });
  };

  for (const d of MH_DISTRICTS) {
    EXACT_NAME_LOOKUP.set(d.id, d);
    EXACT_NAME_LOOKUP.set(normalizeDistrictKey(d.name), d);
    addCandidate(d.name, d);
    if (d.id.includes('_')) {
      addCandidate(d.id.replace(/_/g, ' '), d);
    }
  }

  for (const [alias, targetId] of Object.entries(DISTRICT_ALIASES)) {
    const dist = DISTRICT_BY_ID.get(targetId);
    if (!dist) continue;
    EXACT_NAME_LOOKUP.set(normalizeDistrictKey(alias), dist);
    addCandidate(alias, dist);
  }

  // Longest candidate first so "Mumbai Suburban" matches before "Mumbai"
  // and "Chhatrapati Sambhajinagar" matches before "Sambhajinagar".
  WORD_BOUNDARY_CANDIDATES.sort((a, b) => b.term.length - a.term.length);
}

/**
 * Match a district name or address string to a Maharashtra district:
 * 1. Exact normalized match first (rejecting "Navi Mumbai", which spans Thane & Raigad and must resolve by point).
 * 2. Word-boundary whole-token matching sorted longest-first, after stripping "Navi Mumbai" so it never triggers Mumbai City.
 */
export function matchDistrictByName(name: string): DistrictRecord | null {
  if (!name || !name.trim()) return null;

  const trimmedLower = name.trim().toLowerCase().replace(/\s+/g, ' ');
  // Navi Mumbai spans Thane and Raigad districts and must be resolved by coordinates, never by name.
  if (trimmedLower === 'navi mumbai' || trimmedLower === 'navi mumbai, maharashtra') {
    return null;
  }

  const normalizedKey = normalizeDistrictKey(name);
  if (normalizedKey === 'navi_mumbai') {
    return null;
  }

  // 1. Exact normalized match
  const exact = EXACT_NAME_LOOKUP.get(normalizedKey);
  if (exact) return exact;

  // 2. Strip "Navi Mumbai" before whole-token matching so addresses like
  //    "Navi Mumbai, Thane District, Maharashtra" or "Kharghar, Navi Mumbai, Raigad"
  //    resolve to Thane/Raigad instead of falsely matching the "mumbai" alias.
  const sanitized = trimmedLower.replace(/\bnavi\s+mumbai\b/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!sanitized) return null;

  // Check exact match again after stripping "Navi Mumbai" (e.g. if only a district name remained)
  const sanitizedKey = normalizeDistrictKey(sanitized);
  const exactAfterStrip = EXACT_NAME_LOOKUP.get(sanitizedKey);
  if (exactAfterStrip) return exactAfterStrip;

  // 3. Word-boundary matching, longest term first
  for (const candidate of WORD_BOUNDARY_CANDIDATES) {
    if (candidate.regex.test(sanitized)) {
      return candidate.district;
    }
  }

  return null;
}

/**
 * Explicitly labelled fallback that finds the nearest district polygon centroid.
 * Do NOT use this to silently assign districts for points inside or outside Maharashtra;
 * prefer resolveDistrictByPoint(lat, lon).
 */
export function findNearestDistrict(lat: number, lon: number): {
  district: DistrictRecord;
  distance_km: number;
  method: 'nearest_centroid';
} {
  let best = MH_DISTRICTS[0];
  let bestDist = Infinity;
  for (const d of MH_DISTRICTS) {
    const dist = haversineKm(lat, lon, d.centroid_lat, d.centroid_lon);
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return {
    district: best,
    distance_km: Number(bestDist.toFixed(1)),
    method: 'nearest_centroid',
  };
}
