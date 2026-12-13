import { DISTRICT_ALIASES, MH_DISTRICTS, type DistrictRecord } from './data/mhDistricts';

export const MH_BOUNDS = {
  south: 15.6,
  west: 72.6,
  north: 22.1,
  east: 80.9,
} as const;

const EARTH_RADIUS_KM = 6371.0088;

export function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function isWithinMaharashtraBounds(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= MH_BOUNDS.south &&
    lat <= MH_BOUNDS.north &&
    lon >= MH_BOUNDS.west &&
    lon <= MH_BOUNDS.east
  );
}

export function computeBoundingBox(
  lat: number,
  lon: number,
  radiusKm: number
): [number, number, number, number] {
  const clampedRadius = Math.max(0.25, Math.min(radiusKm, 50));
  const deltaLat = clampedRadius / 111.32;
  const cosLat = Math.max(0.1, Math.cos(toRadians(lat)));
  const deltaLon = clampedRadius / (111.32 * cosLat);
  return [
    roundCoord(lat - deltaLat),
    roundCoord(lon - deltaLon),
    roundCoord(lat + deltaLat),
    roundCoord(lon + deltaLon),
  ];
}

export function roundCoord(value: number, decimals = 5): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export interface StencilCoords {
  label: 'center' | 'north' | 'south' | 'east' | 'west';
  lat: number;
  lon: number;
}

export function buildFivePointStencil(
  lat: number,
  lon: number,
  offsetMeters = 500
): StencilCoords[] {
  const offsetKm = offsetMeters / 1000;
  const dLat = offsetKm / 111.32;
  const dLon = offsetKm / (111.32 * Math.max(0.1, Math.cos(toRadians(lat))));
  return [
    { label: 'center', lat: roundCoord(lat), lon: roundCoord(lon) },
    { label: 'north', lat: roundCoord(lat + dLat), lon: roundCoord(lon) },
    { label: 'south', lat: roundCoord(lat - dLat), lon: roundCoord(lon) },
    { label: 'east', lat: roundCoord(lat), lon: roundCoord(lon + dLon) },
    { label: 'west', lat: roundCoord(lat), lon: roundCoord(lon - dLon) },
  ];
}

export function degreesToCardinal(deg: number): string {
  const normalized = ((deg % 360) + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(normalized / 45) % 8];
}

export function computeSlopeAndAspect(
  centerElev: number,
  northElev: number,
  southElev: number,
  eastElev: number,
  westElev: number,
  offsetMeters = 500
): {
  slope_deg: number;
  aspect_deg: number;
  aspect_cardinal: string;
  relief_m: number;
} {
  const run = offsetMeters * 2;
  const dzDy = (northElev - southElev) / run;
  const dzDx = (eastElev - westElev) / run;
  const gradient = Math.hypot(dzDx, dzDy);
  const slopeDeg = Math.round(((Math.atan(gradient) * 180) / Math.PI) * 10) / 10;

  // Aspect points downhill: opposite of uphill gradient (dzDx, dzDy)
  let aspectDeg = 0;
  if (gradient > 1e-6) {
    const rad = Math.atan2(-dzDx, -dzDy);
    aspectDeg = Math.round((((rad * 180) / Math.PI + 360) % 360) * 10) / 10;
  }

  const all = [centerElev, northElev, southElev, eastElev, westElev];
  const reliefM = Math.round((Math.max(...all) - Math.min(...all)) * 10) / 10;

  return {
    slope_deg: slopeDeg,
    aspect_deg: aspectDeg,
    aspect_cardinal: gradient <= 1e-6 ? 'Flat' : degreesToCardinal(aspectDeg),
    relief_m: reliefM,
  };
}

export type ParsedQuery =
  | { kind: 'coords'; lat: number; lon: number }
  | { kind: 'pin'; pin: string }
  | { kind: 'place'; query: string };

export function parsePlaceOrCoords(raw: string): ParsedQuery {
  const trimmed = raw.trim();
  const coordMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (coordMatch) {
    const lat = Number(coordMatch[1]);
    const lon = Number(coordMatch[2]);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { kind: 'coords', lat: roundCoord(lat), lon: roundCoord(lon) };
    }
  }
  const pinMatch = trimmed.match(/^(4\d{5})$/);
  if (pinMatch) {
    return { kind: 'pin', pin: pinMatch[1] };
  }
  return { kind: 'place', query: trimmed };
}

export function normalizeDistrictKey(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/\bdistrict\b/g, '')
    .replace(/\btaluka\b/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return DISTRICT_ALIASES[cleaned] ?? cleaned;
}

export function matchDistrictByName(name: string): DistrictRecord | null {
  if (!name) return null;
  const key = normalizeDistrictKey(name);
  const direct = MH_DISTRICTS.find((d) => d.id === key || normalizeDistrictKey(d.name) === key);
  if (direct) return direct;
  const lower = name.toLowerCase();
  for (const [alias, targetId] of Object.entries(DISTRICT_ALIASES)) {
    if (lower.includes(alias)) {
      return MH_DISTRICTS.find((d) => d.id === targetId) ?? null;
    }
  }
  return (
    MH_DISTRICTS.find((d) => lower.includes(d.name.toLowerCase())) ?? null
  );
}

export function findNearestDistrict(lat: number, lon: number): {
  district: DistrictRecord;
  distance_km: number;
} {
  let best = MH_DISTRICTS[0];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const d of MH_DISTRICTS) {
    const dist = haversineKm(lat, lon, d.lat, d.lon);
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return { district: best, distance_km: Math.round(bestDist * 10) / 10 };
}
