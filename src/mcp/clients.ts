import type {
  FeaturePin,
  LiveSpatialGrid,
  LiveSpatialGridPoint,
  PlaceCandidate,
  ProbeResult,
  SpatialGridLayer,
  WmsCapabilitiesResponse,
  WmsOverlayCapability,
} from '../types/geo';
import { EXTRA_OVERLAYS } from './layerApis';
import type { TerrainGridData } from './terrain3d';
import { fetchTerrariumDemGrid } from './terrariumDem';
import {
  createAbortError,
  geoCache,
  nominatimRateLimiter,
  overpassSemaphore,
  soilGridsCache,
  soilGridsRateLimiter,
  TTL_MS,
} from './cache';
import {
  computeBoundingBox,
  haversineKm,
  isPointInMaharashtra,
  matchDistrictByName,
  MH_BOUNDS,
  parsePlaceOrCoords,
  resolveDistrict,
  roundCoord,
} from './geo';
import { MH_DISTRICTS } from './data/mhDistricts';

const UNCONFIGURED_USER_AGENT = 'maharashtra-geo-mcp/0.1 (NOMINATIM_USER_AGENT unset)';
let warnedMissingUserAgent = false;

/**
 * Returns the configured User-Agent for Nominatim and upstream HTTP calls.
 * Reads `NOMINATIM_USER_AGENT` from the environment (required per Nominatim Usage Policy).
 */
export function getNominatimUserAgent(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.NOMINATIM_USER_AGENT?.trim();
  if (configured && configured.length > 0) {
    return configured;
  }
  return UNCONFIGURED_USER_AGENT;
}

/** Logs a startup warning once if NOMINATIM_USER_AGENT is not configured. */
export function warnIfNominatimUserAgentMissing(
  env: NodeJS.ProcessEnv = process.env,
  warnFn: (msg: string) => void = (msg) => process.stderr.write(`${msg}\n`)
): boolean {
  const configured = env.NOMINATIM_USER_AGENT?.trim();
  if (!configured) {
    if (!warnedMissingUserAgent || env !== process.env) {
      if (env === process.env) warnedMissingUserAgent = true;
      warnFn(
        '[maharashtra-geo-mcp] WARNING: NOMINATIM_USER_AGENT is not set. Set NOMINATIM_USER_AGENT="maharashtra-geo-mcp/0.1 (https://your-site-or-email)" in .env to comply with Nominatim Usage Policy.'
      );
    }
    return true;
  }
  return false;
}

const DEFAULT_OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

function getAllowedOverpassMirrors(): string[] {
  const raw = process.env.OVERPASS_URLS;
  if (!raw) return DEFAULT_OVERPASS_MIRRORS;
  const parsed = raw
    .split(',')
    .map((u) => u.trim())
    .filter((u) => {
      try {
        const url = new URL(u);
        return (
          url.protocol === 'https:' &&
          !['localhost', '127.0.0.1', '::1', '169.254.169.254'].includes(url.hostname)
        );
      } catch {
        return false;
      }
    });
  return parsed.length > 0 ? parsed : DEFAULT_OVERPASS_MIRRORS;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs: number,
  init?: RequestInit,
  externalSignal?: AbortSignal
): Promise<T> {
  if (externalSignal?.aborted) {
    throw createAbortError('Request aborted by deadline');
  }
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort(externalSignal?.reason ?? createAbortError('Request aborted'));
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => controller.abort(createAbortError(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'User-Agent': getNominatimUserAgent(),
        Accept: 'application/json',
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function geocodeMaharashtra(
  placeOrCoords: string,
  radiusKm = 2,
  signal?: AbortSignal
): Promise<{
  candidates: PlaceCandidate[];
  stale: boolean;
  warnings: string[];
}> {
  const parsed = parsePlaceOrCoords(placeOrCoords);
  const warnings: string[] = [];

  if (parsed.kind === 'coords') {
    const resolved = resolveDistrict(parsed.lat, parsed.lon);
    if (!resolved) {
      warnings.push(
        `Coordinates (${parsed.lat}, ${parsed.lon}) fall outside all 36 Maharashtra district polygons; no Maharashtra district assigned.`
      );
      return {
        candidates: [
          {
            display_name: `${parsed.lat}, ${parsed.lon} (Outside Maharashtra)`,
            short_name: `Pinned (${parsed.lat.toFixed(4)}, ${parsed.lon.toFixed(4)})`,
            district: 'Outside Maharashtra',
            division: 'Outside Maharashtra',
            lat: parsed.lat,
            lon: parsed.lon,
            bbox: computeBoundingBox(parsed.lat, parsed.lon, radiusKm),
            source: 'Direct Coordinates (Outside Maharashtra)',
            confidence: 'low',
          },
        ],
        stale: false,
        warnings,
      };
    }

    const { district } = resolved;
    return {
      candidates: [
        {
          display_name: `${parsed.lat}, ${parsed.lon} (${district.name} District, Maharashtra)`,
          short_name: `Pinned (${parsed.lat.toFixed(4)}, ${parsed.lon.toFixed(4)})`,
          district: district.name,
          division: district.division,
          lat: parsed.lat,
          lon: parsed.lon,
          bbox: computeBoundingBox(parsed.lat, parsed.lon, radiusKm),
          source: 'Direct Coordinates + 36-District Polygon Resolver',
          confidence: 'high',
        },
      ],
      stale: false,
      warnings,
    };
  }

  const cacheKey = `geocode:${placeOrCoords.trim().toLowerCase()}:r=${radiusKm}`;

  if (parsed.kind === 'pin') {
    try {
      const cached = await geoCache.getOrFetch(cacheKey, TTL_MS.GEOCODE, async () => {
        const pinResp = await fetchJsonWithTimeout<
          Array<{
            Status: string;
            PostOffice?: Array<{ Name: string; District: string; State: string; Block?: string }>;
          }>
        >(`https://api.postalpincode.in/pincode/${parsed.pin}`, 7000, undefined, signal);
        const po = pinResp?.[0]?.PostOffice?.find(
          (p) => (p.State || '').trim().toLowerCase() === 'maharashtra'
        );
        if (!po) {
          throw new Error(`PIN ${parsed.pin} not found in Maharashtra`);
        }
        const matchedDist = matchDistrictByName(po.District);
        // Refine coordinates via Nominatim for the post office name
        const q = `${po.Name}, ${po.District}, Maharashtra, India`;
        const nomResult = await nominatimSearch(q, radiusKm, signal);
        const validNom = nomResult.candidates.filter((c) => isPointInMaharashtra(c.lat, c.lon));
        if (validNom.length > 0) {
          return { candidates: validNom, warnings: nomResult.warnings };
        }
        if (matchedDist && isPointInMaharashtra(matchedDist.headquarters_lat, matchedDist.headquarters_lon)) {
          return {
            candidates: [
              {
                display_name: `${po.Name} (PIN ${parsed.pin}), ${matchedDist.name}, Maharashtra`,
                short_name: `${po.Name}, ${matchedDist.name}`,
                district: matchedDist.name,
                division: matchedDist.division,
                lat: matchedDist.headquarters_lat,
                lon: matchedDist.headquarters_lon,
                bbox: computeBoundingBox(
                  matchedDist.headquarters_lat,
                  matchedDist.headquarters_lon,
                  radiusKm
                ),
                source: 'India Post PIN API + District Headquarters',
                confidence: 'medium' as const,
              },
            ],
            warnings: nomResult.warnings,
          };
        }
        throw new Error(`Could not resolve Maharashtra coordinates for PIN ${parsed.pin}`);
      });
      return {
        candidates: cached.value.candidates,
        stale: cached.stale,
        warnings: [
          ...cached.value.warnings,
          ...(cached.stale ? ['Served stale geocoding cache'] : []),
        ],
      };
    } catch {
      warnings.push(`PIN ${parsed.pin} lookup failed or is not in Maharashtra.`);
    }
  }

  // Place name query
  const directDistrict = matchDistrictByName(placeOrCoords);
  try {
    const cached = await geoCache.getOrFetch(cacheKey, TTL_MS.GEOCODE, async () => {
      const nomResult = await nominatimSearch(placeOrCoords, radiusKm, signal);
      if (nomResult.candidates.length > 0) {
        return nomResult;
      }
      if (directDistrict) {
        return {
          candidates: [
            {
              display_name: `${directDistrict.name} Headquarters, ${directDistrict.division} Division, Maharashtra`,
              short_name: `${directDistrict.name}, ${directDistrict.division}`,
              district: directDistrict.name,
              division: directDistrict.division,
              lat: directDistrict.headquarters_lat,
              lon: directDistrict.headquarters_lon,
              bbox: computeBoundingBox(
                directDistrict.headquarters_lat,
                directDistrict.headquarters_lon,
                radiusKm
              ),
              source: 'Built-in 36-District Headquarters Registry',
              confidence: 'medium' as const,
            },
          ],
          warnings: nomResult.warnings,
        };
      }
      return { candidates: [], warnings: nomResult.warnings };
    });

    return {
      candidates: cached.value.candidates,
      stale: cached.stale,
      warnings: [
        ...warnings,
        ...cached.value.warnings,
        ...(cached.stale ? ['Served stale geocoding cache'] : []),
      ],
    };
  } catch {
    if (directDistrict) {
      warnings.push('Nominatim unavailable; resolved via built-in 36-district headquarters registry.');
      return {
        candidates: [
          {
            display_name: `${directDistrict.name} Headquarters, ${directDistrict.division} Division, Maharashtra`,
            short_name: `${directDistrict.name}, ${directDistrict.division}`,
            district: directDistrict.name,
            division: directDistrict.division,
            lat: directDistrict.headquarters_lat,
            lon: directDistrict.headquarters_lon,
            bbox: computeBoundingBox(
              directDistrict.headquarters_lat,
              directDistrict.headquarters_lon,
              radiusKm
            ),
            source: 'Built-in 36-District Headquarters Registry',
            confidence: 'medium',
          },
        ],
        stale: false,
        warnings,
      };
    }
    // Check substring match in district list
    const fuzzy = MH_DISTRICTS.filter((d) =>
      d.name.toLowerCase().includes(placeOrCoords.trim().toLowerCase())
    ).map<PlaceCandidate>((d) => ({
      display_name: `${d.name} Headquarters, ${d.division} Division, Maharashtra`,
      short_name: `${d.name}, ${d.division}`,
      district: d.name,
      division: d.division,
      lat: d.headquarters_lat,
      lon: d.headquarters_lon,
      bbox: computeBoundingBox(d.headquarters_lat, d.headquarters_lon, radiusKm),
      source: 'Built-in 36-District Headquarters Registry',
      confidence: 'medium',
    }));
    warnings.push('Nominatim geocoder unreachable; used local district headquarters matching.');
    return { candidates: fuzzy, stale: false, warnings };
  }
}

const SETTLEMENT_ADDRESS_TYPES = new Set([
  'city',
  'town',
  'village',
  'municipality',
  'suburb',
  'neighbourhood',
  'hamlet',
  'locality',
  'quarter',
]);

async function nominatimSearch(
  rawQuery: string,
  radiusKm = 2,
  signal?: AbortSignal
): Promise<{ candidates: PlaceCandidate[]; warnings: string[] }> {
  return nominatimRateLimiter.run(async () => {
    const q = rawQuery.toLowerCase().includes('maharashtra')
      ? rawQuery
      : `${rawQuery}, Maharashtra, India`;
    const viewbox = `${MH_BOUNDS.west},${MH_BOUNDS.north},${MH_BOUNDS.east},${MH_BOUNDS.south}`;
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(
      q
    )}&addressdetails=1&limit=8&viewbox=${viewbox}&bounded=1&countrycodes=in`;

    const items = await fetchJsonWithTimeout<
      Array<{
        lat: string;
        lon: string;
        display_name: string;
        addresstype?: string;
        type?: string;
        category?: string;
        boundingbox?: [string, string, string, string];
        address?: Record<string, string>;
      }>
    >(url, 7000, undefined, signal);

    const warnings: string[] = [];
    const ranked: Array<{ candidate: PlaceCandidate; isSettlement: boolean }> = [];

    for (const item of items) {
      const lat = roundCoord(Number(item.lat));
      const lon = roundCoord(Number(item.lon));
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

      const addr = item.address ?? {};
      // Require Nominatim address state to be Maharashtra
      if ((addr.state || '').trim().toLowerCase() !== 'maharashtra') {
        continue;
      }

      // Resolve district via 36-district polygon inclusion (with nearshore coastal edge fallback)
      const polyMatch = resolveDistrict(lat, lon);
      if (!polyMatch) {
        continue;
      }
      const matched = polyMatch.district;

      // Cross-check Nominatim's reported district against polygon result; warn on disagreement
      const distGuess = addr.state_district || addr.county || addr.district || '';
      const nomMatched = distGuess ? matchDistrictByName(distGuess) : null;
      if (nomMatched && nomMatched.id !== matched.id) {
        const msg = `District cross-check discrepancy for "${item.display_name}": Nominatim reported "${distGuess}" (${nomMatched.name}), but point (${lat}, ${lon}) is inside ${matched.name} District polygon.`;
        console.warn(`[maharashtra-geo-mcp] ${msg}`);
        warnings.push(msg);
      }

      const addrType = (item.addresstype || item.type || '').toLowerCase();
      const isSettlement =
        SETTLEMENT_ADDRESS_TYPES.has(addrType) || item.category === 'place';

      // If Nominatim returned a coarse administrative district boundary (e.g. "Ratnagiri" state_district
      // at the polygon centroid) and no town coordinate is attached, keep track of it as non-settlement
      // so settlement nodes (town/city/village) always sort ahead of district boundaries.
      const placeLabel =
        addr.village ||
        addr.town ||
        addr.city ||
        addr.suburb ||
        addr.municipality ||
        rawQuery.split(',')[0].trim();

      const bbox: [number, number, number, number] =
        isSettlement && item.boundingbox
          ? [
              roundCoord(Number(item.boundingbox[0])),
              roundCoord(Number(item.boundingbox[2])),
              roundCoord(Number(item.boundingbox[1])),
              roundCoord(Number(item.boundingbox[3])),
            ]
          : computeBoundingBox(lat, lon, radiusKm);

      ranked.push({
        isSettlement,
        candidate: {
          display_name: item.display_name,
          short_name:
            placeLabel.toLowerCase() === matched.name.toLowerCase()
              ? `${matched.name}, ${matched.division}`
              : `${placeLabel}, ${matched.name} District`,
          district: matched.name,
          division: matched.division,
          lat,
          lon,
          bbox,
          source: 'OpenStreetMap Nominatim + 36-District Polygon Resolver',
          confidence: 'high',
        },
      });
    }

    // Prefer settlements (city/town/village/suburb) over coarse administrative district boundaries
    ranked.sort((a, b) => Number(b.isSettlement) - Number(a.isSettlement));

    return {
      candidates: ranked.map((r) => r.candidate),
      warnings,
    };
  }, signal);
}

export async function fetchOpenMeteoElevations(
  points: Array<{ lat: number; lon: number }>,
  signal?: AbortSignal
): Promise<{ elevations: number[]; stale: boolean }> {
  const lats = points.map((p) => p.lat.toFixed(5)).join(',');
  const lons = points.map((p) => p.lon.toFixed(5)).join(',');
  const key = `dem:${lats}:${lons}`;
  const res = await geoCache.getOrFetch(key, TTL_MS.TERRAIN_SOIL, async () => {
    const data = await fetchJsonWithTimeout<{ elevation?: number[] }>(
      `https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`,
      8000,
      undefined,
      signal
    );
    if (!Array.isArray(data.elevation) || data.elevation.length !== points.length) {
      throw new Error('Malformed Open-Meteo elevation payload');
    }
    return data.elevation.map((v) => Math.round(v * 10) / 10);
  });
  return { elevations: res.value, stale: res.stale };
}

/**
 * Fetches a high-resolution real DEM elevation grid (default 96x96, max 192x192)
 * directly from AWS Mapzen Terrarium PNG tiles (z=12..14, <= ~30 m ground resolution).
 * Never synthesizes fallback terrain; throws on upstream DEM failure so callers can show an explicit error + retry.
 */
export async function fetchDemElevationGrid(
  lat: number,
  lon: number,
  radiusKm = 4,
  placeName = 'Selected Area',
  district = 'Maharashtra',
  gridSize = 96,
  explicitBounds?: { south: number; west: number; north: number; east: number } | null,
  signal?: AbortSignal
): Promise<TerrainGridData> {
  return fetchTerrariumDemGrid({
    lat,
    lon,
    radiusKm,
    placeName,
    district,
    gridSize,
    explicitBounds,
    signal,
  });
}

export interface RawOpenMeteoAqi {
  european_aqi: number | null;
  pm2_5: number | null;
  pm10: number | null;
  nitrogen_dioxide: number | null;
  ozone: number | null;
  time: string | null;
}

export async function fetchOpenMeteoAqi(
  lat: number,
  lon: number,
  signal?: AbortSignal
): Promise<{ data: RawOpenMeteoAqi; stale: boolean }> {
  const key = `aqi:${lat.toFixed(3)}:${lon.toFixed(3)}`;
  const res = await geoCache.getOrFetch(key, TTL_MS.LIVE, async () => {
    const payload = await fetchJsonWithTimeout<{
      current?: {
        time?: string;
        european_aqi?: number;
        pm2_5?: number;
        pm10?: number;
        nitrogen_dioxide?: number;
        ozone?: number;
      };
    }>(
      `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat.toFixed(
        5
      )}&longitude=${lon.toFixed(
        5
      )}&current=european_aqi,pm2_5,pm10,nitrogen_dioxide,ozone&timezone=auto`,
      8000,
      undefined,
      signal
    );
    const cur = payload.current;
    if (!cur) throw new Error('Missing current AQI object');
    return {
      european_aqi: cur.european_aqi ?? null,
      pm2_5: cur.pm2_5 ?? null,
      pm10: cur.pm10 ?? null,
      nitrogen_dioxide: cur.nitrogen_dioxide ?? null,
      ozone: cur.ozone ?? null,
      time: cur.time ?? null,
    };
  });
  return { data: res.value, stale: res.stale };
}

export interface RawOpenMeteoWeather {
  wind_speed_10m: number | null;
  wind_direction_10m: number | null;
  wind_gusts_10m: number | null;
  wind_speed_80m: number | null;
  soil_temperature_0cm: number | null;
  soil_moisture_0_to_1cm: number | null;
  time: string | null;
}

export interface OpenMeteoHourlySeries {
  time?: Array<string | null> | null;
  [field: string]: Array<number | string | null> | null | undefined;
}

/**
 * Selects the numeric value from an Open-Meteo `hourly` array corresponding to `currentTime`
 * (exact timestamp match first, then nearest hourly timestamp by elapsed ms).
 * Safely returns `null` if arrays are missing, empty, or contain null/non-finite entries.
 */
export function pickHourlyAtCurrent(
  hourly: OpenMeteoHourlySeries | null | undefined,
  field: string,
  currentTime: string | null | undefined
): number | null {
  if (!hourly || typeof hourly !== 'object') return null;
  const rawSeries = hourly[field];
  if (!Array.isArray(rawSeries) || rawSeries.length === 0) return null;

  const times = Array.isArray(hourly.time) ? hourly.time : null;
  let targetIdx = -1;

  if (times && times.length > 0 && typeof currentTime === 'string' && currentTime.trim().length > 0) {
    const exactIdx = times.indexOf(currentTime);
    if (exactIdx >= 0 && exactIdx < rawSeries.length) {
      targetIdx = exactIdx;
    } else {
      const targetMs = Date.parse(currentTime);
      if (Number.isFinite(targetMs)) {
        let bestDiff = Infinity;
        const limit = Math.min(times.length, rawSeries.length);
        for (let i = 0; i < limit; i++) {
          const ts = times[i];
          if (typeof ts !== 'string') continue;
          const ms = Date.parse(ts);
          if (!Number.isFinite(ms)) continue;
          const diff = Math.abs(ms - targetMs);
          if (diff < bestDiff) {
            bestDiff = diff;
            targetIdx = i;
          }
        }
      }
    }
  }

  if (targetIdx < 0) {
    targetIdx = 0;
  }

  const val = rawSeries[targetIdx];
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val;
  }

  // If the aligned slot is null, check adjacent +/-1 hour slots before returning null
  for (const offset of [-1, 1]) {
    const neighbor = rawSeries[targetIdx + offset];
    if (typeof neighbor === 'number' && Number.isFinite(neighbor)) {
      return neighbor;
    }
  }
  return null;
}

export async function fetchOpenMeteoWeather(
  lat: number,
  lon: number,
  signal?: AbortSignal
): Promise<{ data: RawOpenMeteoWeather; stale: boolean }> {
  const key = `wx:${lat.toFixed(3)}:${lon.toFixed(3)}`;
  const res = await geoCache.getOrFetch(key, TTL_MS.LIVE, async () => {
    const payload = await fetchJsonWithTimeout<{
      current?: {
        time?: string;
        wind_speed_10m?: number;
        wind_direction_10m?: number;
        wind_gusts_10m?: number;
      };
      hourly?: {
        time?: Array<string | null>;
        wind_speed_80m?: Array<number | null>;
        soil_temperature_0cm?: Array<number | null>;
        soil_moisture_0_to_1cm?: Array<number | null>;
      };
    }>(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(
        5
      )}&longitude=${lon.toFixed(
        5
      )}&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m&hourly=wind_speed_80m,soil_temperature_0cm,soil_moisture_0_to_1cm&forecast_days=1&timezone=auto`,
      8000,
      undefined,
      signal
    );
    const cur = payload.current ?? {};
    const hr = payload.hourly ?? {};
    return {
      wind_speed_10m: cur.wind_speed_10m ?? null,
      wind_direction_10m: cur.wind_direction_10m ?? null,
      wind_gusts_10m: cur.wind_gusts_10m ?? null,
      wind_speed_80m: pickHourlyAtCurrent(hr, 'wind_speed_80m', cur.time),
      soil_temperature_0cm: pickHourlyAtCurrent(hr, 'soil_temperature_0cm', cur.time),
      soil_moisture_0_to_1cm: pickHourlyAtCurrent(hr, 'soil_moisture_0_to_1cm', cur.time),
      time: cur.time ?? null,
    };
  });
  return { data: res.value, stale: res.stale };
}

export interface RawNasaPower {
  monthly_mm: number[];
  annual_mm: number;
  monsoon_mm: number;
  monsoon_pct: number;
  mean_temp_c: number | null;
  wind_ann_ms: number | null;
}

const MONTH_DAYS: Array<[string, number]> = [
  ['JAN', 31],
  ['FEB', 28.25],
  ['MAR', 31],
  ['APR', 30],
  ['MAY', 31],
  ['JUN', 30],
  ['JUL', 31],
  ['AUG', 31],
  ['SEP', 30],
  ['OCT', 31],
  ['NOV', 30],
  ['DEC', 31],
];

export async function fetchNasaPowerClimatology(
  lat: number,
  lon: number,
  signal?: AbortSignal
): Promise<{ data: RawNasaPower; stale: boolean }> {
  const key = `nasa:${lat.toFixed(2)}:${lon.toFixed(2)}`;
  const res = await geoCache.getOrFetch(key, TTL_MS.CLIMATE, async () => {
    const payload = await fetchJsonWithTimeout<{
      properties?: {
        parameter?: {
          PRECTOTCORR?: Record<string, number>;
          T2M?: Record<string, number>;
          WS2M?: Record<string, number>;
        };
      };
    }>(
      `https://power.larc.nasa.gov/api/temporal/climatology/point?parameters=T2M,PRECTOTCORR,WS2M&community=AG&longitude=${lon.toFixed(
        4
      )}&latitude=${lat.toFixed(4)}&format=JSON`,
      9000,
      undefined,
      signal
    );
    const param = payload.properties?.parameter;
    if (!param?.PRECTOTCORR) {
      throw new Error('Missing NASA POWER PRECTOTCORR data');
    }
    const pr = param.PRECTOTCORR;
    const monthly = MONTH_DAYS.map(([m, days]) => {
      const v = pr[m];
      if (typeof v !== 'number' || v < 0) return 0;
      return Math.round(v * days * 10) / 10;
    });
    const annual = Math.round(monthly.reduce((a, b) => a + b, 0) * 10) / 10;
    const monsoon = Math.round(monthly.slice(5, 9).reduce((a, b) => a + b, 0) * 10) / 10;
    const monsoonPct = annual > 0 ? Math.round((monsoon / annual) * 1000) / 10 : 0;
    const tAnn = param.T2M?.ANN;
    const wAnn = param.WS2M?.ANN;
    return {
      monthly_mm: monthly,
      annual_mm: annual,
      monsoon_mm: monsoon,
      monsoon_pct: monsoonPct,
      mean_temp_c: typeof tAnn === 'number' && tAnn > -90 ? Math.round(tAnn * 10) / 10 : null,
      wind_ann_ms: typeof wAnn === 'number' && wAnn >= 0 ? Math.round(wAnn * 100) / 100 : null,
    };
  });
  return { data: res.value, stale: res.stale };
}

export const OVERPASS_DEFAULT_LIMIT = 40;

export interface OverpassRawElement {
  type: string;
  id?: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  geometry?: Array<{ lat: number; lon: number }>;
  members?: Array<{ geometry?: Array<{ lat: number; lon: number }> }>;
  tags?: Record<string, string>;
}

export interface OverpassCombinedResult {
  infra: {
    counts: {
      highways: number;
      railways: number;
      hospitals: number;
      substations: number;
      industrial: number;
    };
    features: FeaturePin[];
    truncated: boolean;
  };
  forest: {
    protected_count: number;
    wooded_count: number;
    features: FeaturePin[];
    truncated: boolean;
  };
  surface_water: {
    counts: {
      rivers_streams: number;
      dams_reservoirs: number;
      lakes_wetlands: number;
      canals: number;
    };
    features: FeaturePin[];
    truncated: boolean;
  };
  mirror_used: string;
}

export interface ClassifyOverpassOptions {
  limitPerCategory?: number;
  truncatedHints?: {
    infra?: boolean;
    forest?: boolean;
    surface_water?: boolean;
  };
}

function downsampleGeometry(
  raw: Array<{ lat: number; lon: number }>,
  maxPoints = 64
): Array<[number, number]> {
  const valid = raw.filter(
    (p) =>
      typeof p?.lat === 'number' &&
      Number.isFinite(p.lat) &&
      typeof p?.lon === 'number' &&
      Number.isFinite(p.lon)
  );
  if (valid.length < 2) return [];
  if (valid.length <= maxPoints) {
    return valid.map((p) => [roundCoord(p.lat), roundCoord(p.lon)]);
  }
  const out: Array<[number, number]> = [];
  const stride = (valid.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    const pt = valid[Math.round(i * stride)];
    out.push([roundCoord(pt.lat), roundCoord(pt.lon)]);
  }
  return out;
}

function extractElementAnchorAndGeometry(
  el: OverpassRawElement
): { lat: number; lon: number; geometry?: Array<[number, number]> } | null {
  let geometry: Array<[number, number]> | undefined;

  if (Array.isArray(el.geometry) && el.geometry.length >= 2) {
    const pts = downsampleGeometry(el.geometry);
    if (pts.length >= 2) geometry = pts;
  } else if (Array.isArray(el.members) && el.members.length > 0) {
    let bestMember: Array<{ lat: number; lon: number }> | null = null;
    for (const mem of el.members) {
      if (Array.isArray(mem.geometry) && mem.geometry.length >= 2) {
        if (!bestMember || mem.geometry.length > bestMember.length) {
          bestMember = mem.geometry;
        }
      }
    }
    if (bestMember) {
      const pts = downsampleGeometry(bestMember);
      if (pts.length >= 2) geometry = pts;
    }
  }

  let lat = el.lat ?? el.center?.lat;
  let lon = el.lon ?? el.center?.lon;

  if ((typeof lat !== 'number' || typeof lon !== 'number') && geometry && geometry.length > 0) {
    let sumLat = 0;
    let sumLon = 0;
    for (const [gLat, gLon] of geometry) {
      sumLat += gLat;
      sumLon += gLon;
    }
    lat = sumLat / geometry.length;
    lon = sumLon / geometry.length;
  }

  if (
    typeof lat !== 'number' ||
    !Number.isFinite(lat) ||
    typeof lon !== 'number' ||
    !Number.isFinite(lon)
  ) {
    return null;
  }

  return { lat, lon, geometry };
}

export function buildOverpassSplitQueries(
  lat: number,
  lon: number,
  radiusM: number,
  limitPerCategory = OVERPASS_DEFAULT_LIMIT
): {
  infra: string;
  forest: string;
  surface_water: string;
  civicCap: number;
  highwayCap: number;
} {
  const limit = Math.max(4, Math.min(200, Math.round(limitPerCategory)));
  // Reserve primary quota for civic/rail/power/industrial so highways never starve them
  const highwayCap = Math.max(4, Math.floor(limit * 0.45));
  const civicCap = Math.max(4, limit - highwayCap);

  const infra = `
[out:json][timeout:12];
(
  nwr(around:${radiusM},${lat},${lon})["amenity"="hospital"];
  nwr(around:${radiusM},${lat},${lon})["healthcare"="hospital"];
  nwr(around:${radiusM},${lat},${lon})["railway"~"^(station|rail)$"];
  nwr(around:${radiusM},${lat},${lon})["power"="substation"];
  nwr(around:${radiusM},${lat},${lon})["landuse"="industrial"];
)->.civic;
.civic out center ${civicCap};
(
  way(around:${radiusM},${lat},${lon})["highway"~"^(motorway|trunk|primary|secondary)$"];
)->.roads;
.roads out geom ${highwayCap};
`.trim();

  const forest = `
[out:json][timeout:12];
(
  nwr(around:${radiusM},${lat},${lon})["boundary"~"^(protected_area|national_park)$"];
  nwr(around:${radiusM},${lat},${lon})["leisure"~"^(nature_reserve|park)$"];
  nwr(around:${radiusM},${lat},${lon})["landuse"="forest"];
  nwr(around:${radiusM},${lat},${lon})["natural"="wood"];
);
out geom ${limit};
`.trim();

  const surface_water = `
[out:json][timeout:12];
(
  nwr(around:${radiusM},${lat},${lon})["waterway"~"^(river|stream|dam|canal)$"];
  nwr(around:${radiusM},${lat},${lon})["natural"~"^(water|wetland)$"];
  nwr(around:${radiusM},${lat},${lon})["water"="reservoir"];
);
out geom ${limit};
`.trim();

  return { infra, forest, surface_water, civicCap, highwayCap };
}

export function classifyOverpassElements(
  elements: OverpassRawElement[],
  originLat: number,
  originLon: number,
  options?: ClassifyOverpassOptions
): Omit<OverpassCombinedResult, 'mirror_used'> {
  const limit = Math.max(1, Math.round(options?.limitPerCategory ?? OVERPASS_DEFAULT_LIMIT));
  const highwayCap = Math.max(1, Math.floor(limit * 0.45));

  const infraCounts = { highways: 0, railways: 0, hospitals: 0, substations: 0, industrial: 0 };
  const infraCivicFeatures: FeaturePin[] = [];
  const infraHighwayFeatures: FeaturePin[] = [];
  let protectedCount = 0;
  let woodedCount = 0;
  const forestFeatures: FeaturePin[] = [];
  const waterCounts = { rivers_streams: 0, dams_reservoirs: 0, lakes_wetlands: 0, canals: 0 };
  const waterFeatures: FeaturePin[] = [];

  let infraTruncated = Boolean(options?.truncatedHints?.infra);
  let forestTruncated = Boolean(options?.truncatedHints?.forest);
  let waterTruncated = Boolean(options?.truncatedHints?.surface_water);

  // Dedupe strictly by OSM element type+id (never by name!)
  const seenInfraIds = new Set<string>();
  const seenForestIds = new Set<string>();
  const seenWaterIds = new Set<string>();

  const unnamedCounters: Record<string, number> = {};
  const nextUnnamedLabel = (kindLabel: string): string => {
    const next = (unnamedCounters[kindLabel] ?? 0) + 1;
    unnamedCounters[kindLabel] = next;
    return `Unnamed ${kindLabel} #${next}`;
  };

  for (const el of elements) {
    const tags = el.tags ?? {};
    const anchor = extractElementAnchorAndGeometry(el);
    if (!anchor) continue;
    const { lat: ptLat, lon: ptLon, geometry } = anchor;

    const osmKey =
      el.id !== undefined && el.id !== null
        ? `${el.type}/${el.id}`
        : `${el.type}:${ptLat.toFixed(5)},${ptLon.toFixed(5)}`;
    const dist = Math.round(haversineKm(originLat, originLon, ptLat, ptLon) * 100) / 100;
    const rawName = (tags.name || tags.ref || tags.operator || '').trim();
    const isUnnamed = rawName.length === 0;

    const makePin = (fallbackKind: string, category: string): FeaturePin => {
      const pin: FeaturePin = {
        name: isUnnamed ? nextUnnamedLabel(fallbackKind) : rawName,
        category,
        lat: roundCoord(ptLat),
        lon: roundCoord(ptLon),
        distance_km: dist,
        osm_id: osmKey,
      };
      if (isUnnamed) pin.unnamed = true;
      if (geometry && geometry.length >= 2) pin.geometry = geometry;
      return pin;
    };

    // 1. Infra (public only — never ownership/residential).
    // Collect civic/rail/power/industrial separately from highways so highway-heavy urban areas
    // never starve hospitals, railways, or substations.
    const isHospital = tags.amenity === 'hospital' || tags.healthcare === 'hospital';
    const isRailway = tags.railway === 'station' || tags.railway === 'rail';
    const isSubstation = tags.power === 'substation';
    const isIndustrial = tags.landuse === 'industrial';
    const isHighway =
      Boolean(tags.highway) &&
      ['motorway', 'trunk', 'primary', 'secondary'].includes(tags.highway);

    if ((isHospital || isRailway || isSubstation || isIndustrial || isHighway) && !seenInfraIds.has(osmKey)) {
      if (isHospital || isRailway || isSubstation || isIndustrial) {
        seenInfraIds.add(osmKey);
        if (infraCivicFeatures.length < limit) {
          if (isHospital) {
            infraCivicFeatures.push(makePin('hospital', 'hospital'));
          } else if (isRailway) {
            infraCivicFeatures.push(makePin('railway', 'railway'));
          } else if (isSubstation) {
            infraCivicFeatures.push(makePin('substation', 'substation'));
          } else {
            infraCivicFeatures.push(makePin('industrial zone', 'industrial'));
          }
        } else {
          infraTruncated = true;
        }
      } else if (isHighway) {
        seenInfraIds.add(osmKey);
        if (infraHighwayFeatures.length < highwayCap) {
          infraHighwayFeatures.push(makePin('highway', 'highway'));
        } else {
          infraTruncated = true;
        }
      }
    }

    // 2. Forest, Parks & Protected Areas
    const isProtected =
      tags.boundary === 'protected_area' ||
      tags.leisure === 'nature_reserve' ||
      tags.boundary === 'national_park';
    const isWooded = tags.landuse === 'forest' || tags.natural === 'wood';
    const isPark = tags.leisure === 'park';

    if ((isProtected || isWooded || isPark) && !seenForestIds.has(osmKey)) {
      seenForestIds.add(osmKey);
      if (forestFeatures.length < limit) {
        if (isProtected) {
          protectedCount += 1;
          forestFeatures.push(makePin('protected area', 'protected_area'));
        } else if (isWooded) {
          woodedCount += 1;
          forestFeatures.push(makePin('forest', 'forest'));
        } else {
          woodedCount += 1;
          forestFeatures.push(makePin('park', 'park'));
        }
      } else {
        forestTruncated = true;
      }
    }

    // 3. Surface Water
    const isRiverStream = tags.waterway === 'river' || tags.waterway === 'stream';
    const isDamReservoir = tags.waterway === 'dam' || tags.water === 'reservoir';
    const isCanal = tags.waterway === 'canal';
    const isLakeWetland = tags.natural === 'water' || tags.natural === 'wetland';

    if ((isRiverStream || isDamReservoir || isCanal || isLakeWetland) && !seenWaterIds.has(osmKey)) {
      seenWaterIds.add(osmKey);
      if (waterFeatures.length < limit) {
        if (isRiverStream) {
          waterCounts.rivers_streams += 1;
          waterFeatures.push(makePin(tags.waterway === 'stream' ? 'stream' : 'river', 'river'));
        } else if (isDamReservoir) {
          waterCounts.dams_reservoirs += 1;
          waterFeatures.push(makePin('reservoir', 'reservoir'));
        } else if (isCanal) {
          waterCounts.canals += 1;
          waterFeatures.push(makePin('canal', 'canal'));
        } else {
          waterCounts.lakes_wetlands += 1;
          waterFeatures.push(makePin(tags.natural === 'wetland' ? 'wetland' : 'lake', 'lake'));
        }
      } else {
        waterTruncated = true;
      }
    }
  }

  // Assemble infra features: civic nodes first, then fill remaining quota up to `limit` with highways
  const remainingForHighways = Math.max(0, limit - infraCivicFeatures.length);
  const keptHighways = infraHighwayFeatures.slice(0, remainingForHighways);
  if (keptHighways.length < infraHighwayFeatures.length) {
    infraTruncated = true;
  }
  const infraFeatures = [...infraCivicFeatures, ...keptHighways];
  for (const f of infraFeatures) {
    if (f.category === 'hospital') infraCounts.hospitals += 1;
    else if (f.category === 'railway') infraCounts.railways += 1;
    else if (f.category === 'substation') infraCounts.substations += 1;
    else if (f.category === 'industrial') infraCounts.industrial += 1;
    else if (f.category === 'highway') infraCounts.highways += 1;
  }

  return {
    infra: { counts: infraCounts, features: infraFeatures, truncated: infraTruncated },
    forest: {
      protected_count: protectedCount,
      wooded_count: woodedCount,
      features: forestFeatures,
      truncated: forestTruncated,
    },
    surface_water: {
      counts: waterCounts,
      features: waterFeatures,
      truncated: waterTruncated,
    },
  };
}

async function runSingleOverpassQuery(
  ql: string,
  mirrors: string[],
  signal?: AbortSignal
): Promise<{ elements: OverpassRawElement[]; mirrorUsed: string }> {
  return overpassSemaphore.run(async () => {
    if (signal?.aborted) {
      throw createAbortError('Overpass request aborted by deadline');
    }
    let lastErr: unknown;
    for (const mirror of mirrors) {
      if (signal?.aborted) {
        throw createAbortError('Overpass request aborted by deadline');
      }
      try {
        const payload = await fetchJsonWithTimeout<{ elements?: OverpassRawElement[] }>(
          mirror,
          14000,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `data=${encodeURIComponent(ql)}`,
          },
          signal
        );
        return {
          elements: Array.isArray(payload.elements) ? payload.elements : [],
          mirrorUsed: mirror,
        };
      } catch (err) {
        lastErr = err;
        if (signal?.aborted) throw err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('All Overpass mirrors failed');
  });
}

export async function fetchOverpassCombined(
  lat: number,
  lon: number,
  radiusKm = 2,
  signal?: AbortSignal,
  limitPerCategory = OVERPASS_DEFAULT_LIMIT
): Promise<{ data: OverpassCombinedResult; stale: boolean }> {
  const radiusM = Math.round(Math.max(500, Math.min(radiusKm, 10)) * 1000);
  const limit = Math.max(4, Math.min(200, Math.round(limitPerCategory)));
  const key = `overpass:v2:${lat.toFixed(3)}:${lon.toFixed(3)}:${radiusM}:l=${limit}`;

  const res = await geoCache.getOrFetch(key, TTL_MS.LIVE, async () => {
    if (signal?.aborted) {
      throw createAbortError('Overpass request aborted by deadline');
    }

    const queries = buildOverpassSplitQueries(lat, lon, radiusM, limit);
    const mirrors = getAllowedOverpassMirrors();

    // Run infra, forest, and surface_water queries in parallel with shared deadline signal & mirror fallback
    const [infraSettled, forestSettled, waterSettled] = await Promise.allSettled([
      runSingleOverpassQuery(queries.infra, mirrors, signal),
      runSingleOverpassQuery(queries.forest, mirrors, signal),
      runSingleOverpassQuery(queries.surface_water, mirrors, signal),
    ]);

    const fulfilled = [infraSettled, forestSettled, waterSettled].filter(
      (s): s is PromiseFulfilledResult<{ elements: OverpassRawElement[]; mirrorUsed: string }> =>
        s.status === 'fulfilled'
    );

    if (fulfilled.length === 0) {
      const firstErr =
        infraSettled.status === 'rejected'
          ? infraSettled.reason
          : forestSettled.status === 'rejected'
            ? forestSettled.reason
            : waterSettled.status === 'rejected'
              ? waterSettled.reason
              : new Error('All Overpass category queries failed');
      throw firstErr instanceof Error ? firstErr : new Error(String(firstErr));
    }

    const infraEls = infraSettled.status === 'fulfilled' ? infraSettled.value.elements : [];
    const forestEls = forestSettled.status === 'fulfilled' ? forestSettled.value.elements : [];
    const waterEls = waterSettled.status === 'fulfilled' ? waterSettled.value.elements : [];

    const infraRoadCount = infraEls.filter((e) => Boolean(e.tags?.highway)).length;
    const infraCivicCount = infraEls.length - infraRoadCount;

    const classified = classifyOverpassElements(
      [...infraEls, ...forestEls, ...waterEls],
      lat,
      lon,
      {
        limitPerCategory: limit,
        truncatedHints: {
          infra:
            infraRoadCount >= queries.highwayCap ||
            infraCivicCount >= queries.civicCap ||
            infraEls.length >= limit,
          forest: forestEls.length >= limit,
          surface_water: waterEls.length >= limit,
        },
      }
    );

    return {
      ...classified,
      mirror_used: fulfilled[0].value.mirrorUsed,
    };
  });

  return { data: res.value, stale: res.stale };
}

export interface RawSoilGrids {
  clay_pct: number | null;
  sand_pct: number | null;
  silt_pct: number | null;
  ph: number | null;
  soc_g_kg: number | null;
}

/** Canonical 3-decimal LRU cache key for ISRIC SoilGrids v2.0 point queries. */
export function buildSoilGridsCacheKey(lat: number, lon: number): string {
  return `soilgrids:${lat.toFixed(3)}:${lon.toFixed(3)}`;
}

export async function fetchSoilGrids(
  lat: number,
  lon: number,
  signal?: AbortSignal
): Promise<{ data: RawSoilGrids; stale: boolean }> {
  const key = buildSoilGridsCacheKey(lat, lon);
  const res = await soilGridsCache.getOrFetch(key, TTL_MS.SOILGRIDS, async () => {
    return soilGridsRateLimiter.run(async () => {
      const url = `https://rest.isric.org/soilgrids/v2.0/properties/query?lon=${lon.toFixed(
        4
      )}&lat=${lat.toFixed(
        4
      )}&property=clay&property=sand&property=silt&property=phh2o&property=soc&depth=0-5cm&value=mean`;
      const payload = await fetchJsonWithTimeout<{
        properties?: {
          layers?: Array<{
            name: string;
            depths?: Array<{ values?: { mean?: number | null } }>;
          }>;
        };
      }>(url, 6000, undefined, signal);

      const layers = payload.properties?.layers ?? [];
      const pick = (name: string): number | null => {
        const layer = layers.find((l) => l.name === name);
        const mean = layer?.depths?.[0]?.values?.mean;
        return typeof mean === 'number' ? mean : null;
      };

      const clay = pick('clay');
      const sand = pick('sand');
      const silt = pick('silt');
      const ph = pick('phh2o');
      const soc = pick('soc');

      if (clay === null && sand === null && ph === null) {
        throw new Error('SoilGrids returned empty cell');
      }

      return {
        clay_pct: clay !== null ? Math.round((clay / 10) * 10) / 10 : null,
        sand_pct: sand !== null ? Math.round((sand / 10) * 10) / 10 : null,
        silt_pct: silt !== null ? Math.round((silt / 10) * 10) / 10 : null,
        ph: ph !== null ? Math.round((ph / 10) * 10) / 10 : null,
        soc_g_kg: soc !== null ? Math.round((soc / 10) * 10) / 10 : null,
      };
    }, signal);
  });
  return { data: res.value, stale: res.stale };
}

export async function queryDataGovIn(
  resourceId: string,
  filters: Record<string, string> = {},
  limit = 10,
  signal?: AbortSignal
): Promise<{
  skipped: boolean;
  reason?: string;
  records: Array<Record<string, unknown>>;
  total?: number;
}> {
  const apiKey = process.env.DATA_GOV_IN_API_KEY?.trim();
  if (!apiKey) {
    return {
      skipped: true,
      reason: 'DATA_GOV_IN_API_KEY is not configured in server environment.',
      records: [],
    };
  }
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(resourceId)) {
    throw new Error('Invalid data.gov.in resource_id format');
  }
  const params = new URLSearchParams({
    'api-key': apiKey,
    format: 'json',
    limit: String(Math.max(1, Math.min(limit, 50))),
  });
  for (const [k, v] of Object.entries(filters)) {
    if (/^[a-zA-Z0-9_.-]{1,40}$/.test(k) && v.trim()) {
      params.set(`filters[${k}]`, v.trim());
    }
  }
  const url = `https://api.data.gov.in/resource/${resourceId}?${params.toString()}`;
  const payload = await fetchJsonWithTimeout<{
    records?: Array<Record<string, unknown>>;
    total?: number;
  }>(url, 10000, undefined, signal);
  return {
    skipped: false,
    records: Array.isArray(payload.records) ? payload.records : [],
    total: payload.total,
  };
}

export async function probeAllProviders(): Promise<ProbeResult[]> {
  const sampleLat = 18.76363;
  const sampleLon = 73.45275;
  const checks: Array<() => Promise<ProbeResult>> = [
    async () => {
      const t0 = Date.now();
      try {
        await fetchOpenMeteoElevations([{ lat: sampleLat, lon: sampleLon }]);
        return {
          provider: 'Open-Meteo Elevation (Copernicus DEM 90m)',
          endpoint: 'https://api.open-meteo.com/v1/elevation',
          status: 'ok',
          latency_ms: Date.now() - t0,
          detail: 'Zero-key Copernicus DEM elevation reachable',
        };
      } catch (e) {
        return {
          provider: 'Open-Meteo Elevation (Copernicus DEM 90m)',
          endpoint: 'https://api.open-meteo.com/v1/elevation',
          status: 'unreachable',
          latency_ms: Date.now() - t0,
          detail: e instanceof Error ? e.message : 'Request failed',
        };
      }
    },
    async () => {
      const t0 = Date.now();
      try {
        await fetchOpenMeteoAqi(sampleLat, sampleLon);
        return {
          provider: 'Open-Meteo Air Quality (CAMS)',
          endpoint: 'https://air-quality-api.open-meteo.com/v1/air-quality',
          status: 'ok',
          latency_ms: Date.now() - t0,
          detail: 'Zero-key CAMS AQI reachable',
        };
      } catch (e) {
        return {
          provider: 'Open-Meteo Air Quality (CAMS)',
          endpoint: 'https://air-quality-api.open-meteo.com/v1/air-quality',
          status: 'unreachable',
          latency_ms: Date.now() - t0,
          detail: e instanceof Error ? e.message : 'Request failed',
        };
      }
    },
    async () => {
      const t0 = Date.now();
      try {
        await fetchNasaPowerClimatology(sampleLat, sampleLon);
        return {
          provider: 'NASA POWER 30-Year Climatology',
          endpoint: 'https://power.larc.nasa.gov/api/temporal/climatology/point',
          status: 'ok',
          latency_ms: Date.now() - t0,
          detail: '30-year monthly rainfall & wind normals reachable',
        };
      } catch (e) {
        return {
          provider: 'NASA POWER 30-Year Climatology',
          endpoint: 'https://power.larc.nasa.gov/api/temporal/climatology/point',
          status: 'unreachable',
          latency_ms: Date.now() - t0,
          detail: e instanceof Error ? e.message : 'Request failed',
        };
      }
    },
    async () => {
      const t0 = Date.now();
      try {
        const res = await fetch(
          'https://bhuvan-vec2.nrsc.gov.in/bhuvan/lulc/wms?service=WMS&request=GetCapabilities',
          { signal: AbortSignal.timeout(6000) }
        );
        return {
          provider: 'ISRO Bhuvan 1:50K LULC WMS',
          endpoint: 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/lulc/wms',
          status: res.ok ? 'ok' : 'degraded',
          latency_ms: Date.now() - t0,
          detail: res.ok ? 'WMS GetCapabilities responded' : `HTTP ${res.status}`,
        };
      } catch (e) {
        return {
          provider: 'ISRO Bhuvan 1:50K LULC WMS',
          endpoint: 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/lulc/wms',
          status: 'degraded',
          latency_ms: Date.now() - t0,
          detail: e instanceof Error ? e.message : 'Slow or blocked WMS',
        };
      }
    },
    async () => ({
      provider: 'OGD India (data.gov.in)',
      endpoint: 'https://api.data.gov.in/resource/',
      status: process.env.DATA_GOV_IN_API_KEY ? 'ok' : 'skipped',
      latency_ms: 0,
      detail: process.env.DATA_GOV_IN_API_KEY
        ? 'DATA_GOV_IN_API_KEY configured'
        : 'Skipped: optional DATA_GOV_IN_API_KEY not set (zero-key mode active)',
    }),
    async () => ({
      provider: 'IMD District Warnings',
      endpoint: 'https://mausam.imd.gov.in/',
      status: process.env.IMD_ENABLED === 'true' ? 'ok' : 'skipped',
      latency_ms: 0,
      detail:
        process.env.IMD_ENABLED === 'true'
          ? 'IMD_ENABLED=true'
          : 'Skipped: IMD requires whitelisted IP (IMD_ENABLED=false)',
    }),
  ];

  return Promise.all(checks.map((fn) => fn()));
}

/**
 * Fetches a real multi-point live spatial grid (4x4 = 16 geographic points in ONE batched Open-Meteo HTTP call)
 * across the visible map viewport for AQI (CAMS), Wind (10m vectors + gusts), Rainfall (live precipitation),
 * or Soil (live 0-7cm soil moisture & surface temperature).
 */
export async function fetchLiveSpatialGrid(
  layer: SpatialGridLayer,
  rawBounds: { south: number; west: number; north: number; east: number },
  gridSize = 4
): Promise<LiveSpatialGrid> {
  const rows = Math.max(3, Math.min(5, Math.round(gridSize)));
  const cols = rows;

  // Clamp and quantize viewport bounds slightly so panning/zooming hits cache cleanly
  const south = Math.max(14.5, Math.min(23.5, Math.floor(rawBounds.south * 10) / 10));
  const north = Math.max(south + 0.08, Math.min(23.8, Math.ceil(rawBounds.north * 10) / 10));
  const west = Math.max(71.0, Math.min(82.0, Math.floor(rawBounds.west * 10) / 10));
  const east = Math.max(west + 0.08, Math.min(82.5, Math.ceil(rawBounds.east * 10) / 10));
  const bounds = { south, west, north, east };

  // Build ordered North-to-South, West-to-East coordinate grid
  const coords: Array<{ lat: number; lon: number }> = [];
  for (let r = 0; r < rows; r++) {
    const lat = Number((north - (r / (rows - 1)) * (north - south)).toFixed(4));
    for (let c = 0; c < cols; c++) {
      const lon = Number((west + (c / (cols - 1)) * (east - west)).toFixed(4));
      coords.push({ lat, lon });
    }
  }

  const lats = coords.map((p) => p.lat.toFixed(4)).join(',');
  const lons = coords.map((p) => p.lon.toFixed(4)).join(',');
  const cacheGroup = layer === 'aqi' ? 'aqi' : 'wx';
  const cacheKey = `spatial-grid:${cacheGroup}:${south.toFixed(1)},${west.toFixed(1)},${north.toFixed(1)},${east.toFixed(1)}:${rows}`;

  if (layer === 'aqi') {
    const res = await geoCache.getOrFetch(cacheKey, TTL_MS.LIVE, async () => {
      const raw = await fetchJsonWithTimeout<unknown>(
        `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lats}&longitude=${lons}&current=european_aqi,pm2_5,pm10`,
        9000
      );
      const list = Array.isArray(raw) ? raw : [raw];
      if (list.length !== coords.length) {
        throw new Error(`Expected ${coords.length} AQI grid points, got ${list.length}`);
      }
      return coords.map<LiveSpatialGridPoint>((pt, idx) => {
        const cur = (list[idx] as { current?: { european_aqi?: number; pm2_5?: number } })?.current ?? {};
        return {
          lat: pt.lat,
          lon: pt.lon,
          eaqi: typeof cur.european_aqi === 'number' ? cur.european_aqi : null,
          pm2_5: typeof cur.pm2_5 === 'number' ? cur.pm2_5 : null,
        };
      });
    });

    return {
      layer,
      bounds,
      rows,
      cols,
      points: res.value,
      source: `Open-Meteo CAMS Air Quality (${rows}×${cols} live grid)`,
      retrieved_at: new Date().toISOString(),
      live: true,
      stale: res.stale,
    };
  }

  // Wind, Rainfall, and Soil all share ONE batched Open-Meteo Forecast query
  const res = await geoCache.getOrFetch(cacheKey, TTL_MS.LIVE, async () => {
    const raw = await fetchJsonWithTimeout<unknown>(
      `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation,rain&hourly=soil_moisture_0_to_1cm,soil_temperature_0cm&forecast_days=1&timezone=auto`,
      9500
    );
    const list = Array.isArray(raw) ? raw : [raw];
    if (list.length !== coords.length) {
      throw new Error(`Expected ${coords.length} weather grid points, got ${list.length}`);
    }
    return coords.map<LiveSpatialGridPoint>((pt, idx) => {
      const item = list[idx] as {
        current?: {
          time?: string;
          wind_speed_10m?: number;
          wind_direction_10m?: number;
          wind_gusts_10m?: number;
          precipitation?: number;
          rain?: number;
        };
        hourly?: {
          time?: Array<string | null>;
          soil_moisture_0_to_1cm?: Array<number | null>;
          soil_temperature_0cm?: Array<number | null>;
        };
      };
      const cur = item?.current ?? {};
      const hr = item?.hourly ?? {};
      const sm = pickHourlyAtCurrent(hr, 'soil_moisture_0_to_1cm', cur.time);
      const st = pickHourlyAtCurrent(hr, 'soil_temperature_0cm', cur.time);
      return {
        lat: pt.lat,
        lon: pt.lon,
        wind_speed_kmh: typeof cur.wind_speed_10m === 'number' ? cur.wind_speed_10m : null,
        wind_dir_deg: typeof cur.wind_direction_10m === 'number' ? cur.wind_direction_10m : null,
        wind_gusts_kmh: typeof cur.wind_gusts_10m === 'number' ? cur.wind_gusts_10m : null,
        precip_mm_per_hr:
          typeof cur.precipitation === 'number'
            ? cur.precipitation
            : typeof cur.rain === 'number'
              ? cur.rain
              : null,
        soil_moisture: sm,
        soil_temp_c: st,
      };
    });
  });

  const sourceLabel =
    layer === 'wind'
      ? `Open-Meteo ECMWF/GFS 10m Wind (${rows}×${cols} live grid)`
      : layer === 'rainfall'
        ? `Open-Meteo Live Precipitation + IMD 1971–2020 (50-yr) District Normals (${rows}×${cols})`
        : `Open-Meteo Live 0–1 cm Soil Moisture (${rows}×${cols} grid)`;

  return {
    layer,
    bounds,
    rows,
    cols,
    points: res.value,
    source: sourceLabel,
    retrieved_at: new Date().toISOString(),
    live: true,
    stale: res.stale,
  };
}

/**
 * Pure parser for OGC WMS 1.1.1 / 1.3.0 GetCapabilities XML documents.
 * Detects ServiceExceptionReport responses, verifies layer names, and selects
 * EPSG:3857 when supported (falling back to EPSG:4326).
 */
export function parseWmsCapabilitiesXml(
  xml: string,
  expectedOverlays: Array<{ id: string; wmsLayer: string }>
): Record<string, WmsOverlayCapability> {
  const out: Record<string, WmsOverlayCapability> = {};

  if (!xml || !xml.trim()) {
    for (const ov of expectedOverlays) {
      out[ov.id] = { available: false, layer: ov.wmsLayer, error: 'Empty WMS capabilities response' };
    }
    return out;
  }

  // Detect OGC ServiceExceptionReport or HTML error page
  if (/<(?:[a-z0-9_-]+:)?ServiceExceptionReport\b/i.test(xml) || /<ServiceException\b/i.test(xml)) {
    const msgMatch = xml.match(/<(?:[a-z0-9_-]+:)?ServiceException[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?ServiceException>/i);
    const reason = msgMatch ? msgMatch[1].replace(/<[^>]+>/g, '').trim() : 'WMS ServiceExceptionReport';
    for (const ov of expectedOverlays) {
      out[ov.id] = { available: false, layer: ov.wmsLayer, error: reason || 'WMS ServiceExceptionReport' };
    }
    return out;
  }

  if (!/<(?:WMT_MS_Capabilities|WMS_Capabilities)\b/i.test(xml)) {
    for (const ov of expectedOverlays) {
      out[ov.id] = { available: false, layer: ov.wmsLayer, error: 'Non-WMS capabilities response' };
    }
    return out;
  }

  const version: '1.1.1' | '1.3.0' = /<WMS_Capabilities\b[^>]*version=["']1\.3\./i.test(xml)
    ? '1.3.0'
    : '1.1.1';

  // Extract all declared SRS / CRS codes in the capabilities document (root + child layers inherit per OGC spec)
  const srsMatches = Array.from(xml.matchAll(/<(?:SRS|CRS)>([^<]+)<\/(?:SRS|CRS)>/gi)).map((m) =>
    m[1].trim().toUpperCase()
  );
  const supportedSrs = new Set<string>(srsMatches);
  const chosenSrs: 'EPSG:3857' | 'EPSG:4326' | null = supportedSrs.has('EPSG:3857')
    ? 'EPSG:3857'
    : supportedSrs.has('EPSG:4326')
      ? 'EPSG:4326'
      : null;

  // Extract all <Layer> <Name> values (strip <Style> blocks first so style names don't collide)
  const withoutStyles = xml.replace(/<Style\b[\s\S]*?<\/Style>/gi, '');
  const layerNames = new Set<string>();
  const layerNamesLower = new Map<string, string>();
  for (const m of withoutStyles.matchAll(/<Name>([^<]+)<\/Name>/gi)) {
    const name = m[1].trim();
    if (!name || name.toUpperCase() === 'OGC:WMS' || name.toUpperCase() === 'WMS') continue;
    layerNames.add(name);
    layerNamesLower.set(name.toLowerCase(), name);
  }

  for (const ov of expectedOverlays) {
    const exact = layerNames.has(ov.wmsLayer)
      ? ov.wmsLayer
      : layerNamesLower.get(ov.wmsLayer.toLowerCase()) ??
        (ov.wmsLayer.includes(':')
          ? layerNamesLower.get(ov.wmsLayer.split(':')[1].toLowerCase())
          : undefined);

    if (!exact) {
      out[ov.id] = {
        available: false,
        layer: ov.wmsLayer,
        error: `Layer "${ov.wmsLayer}" not advertised by WMS GetCapabilities`,
      };
      continue;
    }

    if (!chosenSrs) {
      out[ov.id] = {
        available: false,
        layer: exact,
        error: 'Neither EPSG:3857 nor EPSG:4326 supported by WMS server',
      };
      continue;
    }

    out[ov.id] = {
      available: true,
      layer: exact,
      srs: chosenSrs,
      version,
    };
  }

  return out;
}

async function fetchXmlWithTimeout(
  url: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<string> {
  if (externalSignal?.aborted) {
    throw createAbortError('WMS GetCapabilities request aborted');
  }
  const controller = new AbortController();
  const onExternalAbort = () =>
    controller.abort(externalSignal?.reason ?? createAbortError('Request aborted'));
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(
    () => controller.abort(createAbortError(`WMS GetCapabilities timed out after ${timeoutMs}ms`)),
    timeoutMs
  );
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': getNominatimUserAgent(),
        Accept: 'application/xml, text/xml, */*',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Queries ISRO Bhuvan WMS GetCapabilities endpoints (cached 24h in geoCache),
 * returning per-overlay availability, verified layer name, and chosen SRS (EPSG:3857 or EPSG:4326).
 */
export async function fetchBhuvanWmsCapabilities(
  signal?: AbortSignal
): Promise<WmsCapabilitiesResponse> {
  const key = 'wms:bhuvan:capabilities:v1';
  const res = await geoCache.getOrFetch(key, TTL_MS.WMS_CAPABILITIES, async () => {
    const overlays: Record<string, WmsOverlayCapability> = {};

    // Group OGC WMS overlays by base endpoint URL
    const byEndpoint = new Map<string, Array<{ id: string; wmsLayer: string }>>();
    for (const spec of EXTRA_OVERLAYS) {
      if (spec.protocol === 'OGC WMS' && spec.wmsLayer) {
        const list = byEndpoint.get(spec.url) ?? [];
        list.push({ id: spec.id, wmsLayer: spec.wmsLayer });
        byEndpoint.set(spec.url, list);
      } else {
        overlays[spec.id] = { available: true, srs: 'EPSG:3857' };
      }
    }

    await Promise.all(
      Array.from(byEndpoint.entries()).map(async ([endpoint, group]) => {
        const capUrl = `${endpoint}?service=WMS&request=GetCapabilities&version=1.1.1`;
        try {
          const xml = await fetchXmlWithTimeout(capUrl, 6500, signal);
          const parsed = parseWmsCapabilitiesXml(xml, group);
          Object.assign(overlays, parsed);
        } catch (err) {
          const reason = err instanceof Error ? err.message : 'WMS GetCapabilities unreachable';
          for (const ov of group) {
            overlays[ov.id] = {
              available: false,
              layer: ov.wmsLayer,
              error: reason,
            };
          }
        }
      })
    );

    return {
      checked_at: new Date().toISOString(),
      overlays,
    };
  });

  return {
    checked_at: res.value.checked_at,
    stale: res.stale,
    overlays: res.value.overlays,
  };
}

