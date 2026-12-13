import type {
  FeaturePin,
  LiveSpatialGrid,
  LiveSpatialGridPoint,
  PlaceCandidate,
  ProbeResult,
  SpatialGridLayer,
  TerrainValue,
} from '../types/geo';
import {
  buildGridSampleCoordinates,
  buildGridSampleCoordinatesFromBounds,
  summarizeElevationArray,
  synthesizeFallbackTerrainGrid,
  type TerrainGridData,
} from './terrain3d';
import { geoCache, nominatimSemaphore, overpassSemaphore, TTL_MS } from './cache';
import {
  computeBoundingBox,
  haversineKm,
  isPointInMaharashtra,
  matchDistrictByName,
  MH_BOUNDS,
  parsePlaceOrCoords,
  resolveDistrictByPoint,
  roundCoord,
} from './geo';
import { MH_DISTRICTS } from './data/mhDistricts';

const DEFAULT_USER_AGENT =
  process.env.MH_GEO_USER_AGENT || 'maharashtra-geo-mcp/0.1 (contact: geo-mcp@example.org)';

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
  init?: RequestInit
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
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
  }
}

export async function geocodeMaharashtra(
  placeOrCoords: string,
  radiusKm = 2
): Promise<{
  candidates: PlaceCandidate[];
  stale: boolean;
  warnings: string[];
}> {
  const parsed = parsePlaceOrCoords(placeOrCoords);
  const warnings: string[] = [];

  if (parsed.kind === 'coords') {
    const resolved = resolveDistrictByPoint(parsed.lat, parsed.lon);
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
        >(`https://api.postalpincode.in/pincode/${parsed.pin}`, 7000);
        const po = pinResp?.[0]?.PostOffice?.find(
          (p) => (p.State || '').trim().toLowerCase() === 'maharashtra'
        );
        if (!po) {
          throw new Error(`PIN ${parsed.pin} not found in Maharashtra`);
        }
        const matchedDist = matchDistrictByName(po.District);
        // Refine coordinates via Nominatim for the post office name
        const q = `${po.Name}, ${po.District}, Maharashtra, India`;
        const nomResult = await nominatimSearch(q, radiusKm);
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
      const nomResult = await nominatimSearch(placeOrCoords, radiusKm);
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
  radiusKm = 2
): Promise<{ candidates: PlaceCandidate[]; warnings: string[] }> {
  return nominatimSemaphore.run(async () => {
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
    >(url, 7000);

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

      // Resolve district strictly via point-in-polygon against the 36 Maharashtra district polygons
      const polyMatch = resolveDistrictByPoint(lat, lon);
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
  });
}

export async function fetchOpenMeteoElevations(
  points: Array<{ lat: number; lon: number }>
): Promise<{ elevations: number[]; stale: boolean }> {
  const lats = points.map((p) => p.lat.toFixed(5)).join(',');
  const lons = points.map((p) => p.lon.toFixed(5)).join(',');
  const key = `dem:${lats}:${lons}`;
  const res = await geoCache.getOrFetch(key, TTL_MS.TERRAIN_SOIL, async () => {
    const data = await fetchJsonWithTimeout<{ elevation?: number[] }>(
      `https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`,
      8000
    );
    if (!Array.isArray(data.elevation) || data.elevation.length !== points.length) {
      throw new Error('Malformed Open-Meteo elevation payload');
    }
    return data.elevation.map((v) => Math.round(v * 10) / 10);
  });
  return { elevations: res.value, stale: res.stale };
}

/**
 * Fetches a real multi-point Copernicus DEM 90m elevation grid (default 10x10 = 100 points in 1 batch call)
 * around any selected map location, with deterministic stencil-anchored fallback if upstream fails.
 */
export async function fetchDemElevationGrid(
  lat: number,
  lon: number,
  radiusKm = 4,
  placeName = 'Selected Area',
  district = 'Maharashtra',
  terrainHint?: TerrainValue | null,
  gridSize = 10,
  explicitBounds?: { south: number; west: number; north: number; east: number } | null
): Promise<TerrainGridData> {
  const clampedSize = Math.max(6, Math.min(10, Math.round(gridSize)));
  const clampedRadius = Math.max(0.2, Math.min(15, radiusKm));
  const { bounds, points } = explicitBounds
    ? buildGridSampleCoordinatesFromBounds(explicitBounds, clampedSize, clampedSize)
    : buildGridSampleCoordinates(lat, lon, clampedRadius, clampedSize, clampedSize);

  const centerLat = explicitBounds
    ? Number(((bounds.south + bounds.north) * 0.5).toFixed(5))
    : lat;
  const centerLon = explicitBounds
    ? Number(((bounds.west + bounds.east) * 0.5).toFixed(5))
    : lon;
  const effectiveRadiusKm = explicitBounds
    ? Math.max(0.2, Number((((bounds.north - bounds.south) * 111.32) * 0.5).toFixed(3)))
    : clampedRadius;

  try {
    const { elevations, stale } = await fetchOpenMeteoElevations(points);
    const stats = summarizeElevationArray(elevations);
    return {
      center: { lat: centerLat, lon: centerLon, name: placeName, district },
      radius_km: effectiveRadiusKm,
      bounds,
      rows: clampedSize,
      cols: clampedSize,
      elevations_m: elevations,
      ...stats,
      source: 'Open-Meteo Copernicus DEM 90m',
      stale,
      retrieved_at: new Date().toISOString(),
    };
  } catch {
    return synthesizeFallbackTerrainGrid(
      centerLat,
      centerLon,
      effectiveRadiusKm,
      placeName,
      district,
      terrainHint,
      clampedSize,
      clampedSize,
      explicitBounds
    );
  }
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
  lon: number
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
      )}&current=european_aqi,pm2_5,pm10,nitrogen_dioxide,ozone`,
      8000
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

export async function fetchOpenMeteoWeather(
  lat: number,
  lon: number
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
        wind_speed_80m?: number[];
        soil_temperature_0cm?: number[];
        soil_moisture_0_to_1cm?: number[];
      };
    }>(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(
        5
      )}&longitude=${lon.toFixed(
        5
      )}&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m&hourly=wind_speed_80m,soil_temperature_0cm,soil_moisture_0_to_1cm&forecast_days=1`,
      8000
    );
    const cur = payload.current ?? {};
    const hr = payload.hourly ?? {};
    return {
      wind_speed_10m: cur.wind_speed_10m ?? null,
      wind_direction_10m: cur.wind_direction_10m ?? null,
      wind_gusts_10m: cur.wind_gusts_10m ?? null,
      wind_speed_80m: hr.wind_speed_80m?.[0] ?? null,
      soil_temperature_0cm: hr.soil_temperature_0cm?.[0] ?? null,
      soil_moisture_0_to_1cm: hr.soil_moisture_0_to_1cm?.[0] ?? null,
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
  lon: number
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
      9000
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
  };
  forest: {
    protected_count: number;
    wooded_count: number;
    features: FeaturePin[];
  };
  surface_water: {
    counts: {
      rivers_streams: number;
      dams_reservoirs: number;
      lakes_wetlands: number;
      canals: number;
    };
    features: FeaturePin[];
  };
  mirror_used: string;
}

export function classifyOverpassElements(
  elements: Array<{
    type: string;
    lat?: number;
    lon?: number;
    center?: { lat: number; lon: number };
    tags?: Record<string, string>;
  }>,
  originLat: number,
  originLon: number
): Omit<OverpassCombinedResult, 'mirror_used'> {
  const infraCounts = { highways: 0, railways: 0, hospitals: 0, substations: 0, industrial: 0 };
  const infraFeatures: FeaturePin[] = [];
  let protectedCount = 0;
  let woodedCount = 0;
  const forestFeatures: FeaturePin[] = [];
  const waterCounts = { rivers_streams: 0, dams_reservoirs: 0, lakes_wetlands: 0, canals: 0 };
  const waterFeatures: FeaturePin[] = [];

  const seenNames = new Set<string>();

  for (const el of elements) {
    const tags = el.tags ?? {};
    const ptLat = el.lat ?? el.center?.lat;
    const ptLon = el.lon ?? el.center?.lon;
    if (typeof ptLat !== 'number' || typeof ptLon !== 'number') continue;
    const dist = Math.round(haversineKm(originLat, originLon, ptLat, ptLon) * 100) / 100;
    const rawName = tags.name || tags.ref || tags.operator || '';

    const pushUnique = (list: FeaturePin[], max: number, name: string, category: string) => {
      if (list.length >= max) return;
      const dedupeKey = `${category}:${name.toLowerCase()}`;
      if (seenNames.has(dedupeKey)) return;
      seenNames.add(dedupeKey);
      list.push({
        name,
        category,
        lat: roundCoord(ptLat),
        lon: roundCoord(ptLon),
        distance_km: dist,
      });
    };

    // Infra (public only — never ownership/residential)
    if (
      tags.highway &&
      ['motorway', 'trunk', 'primary', 'secondary'].includes(tags.highway)
    ) {
      infraCounts.highways += 1;
      pushUnique(infraFeatures, 8, rawName || `Highway (${tags.highway})`, 'highway');
    } else if (tags.railway === 'station' || tags.railway === 'rail') {
      infraCounts.railways += 1;
      pushUnique(infraFeatures, 8, rawName || 'Railway Line / Station', 'railway');
    } else if (tags.amenity === 'hospital' || tags.healthcare === 'hospital') {
      infraCounts.hospitals += 1;
      pushUnique(infraFeatures, 8, rawName || 'Public Hospital', 'hospital');
    } else if (tags.power === 'substation') {
      infraCounts.substations += 1;
      pushUnique(infraFeatures, 8, rawName || 'Power Substation', 'substation');
    } else if (tags.landuse === 'industrial') {
      infraCounts.industrial += 1;
      pushUnique(infraFeatures, 8, rawName || 'MIDC / Industrial Zone', 'industrial');
    }

    // Forest & Protected Areas
    if (
      tags.boundary === 'protected_area' ||
      tags.leisure === 'nature_reserve' ||
      tags.boundary === 'national_park'
    ) {
      protectedCount += 1;
      pushUnique(forestFeatures, 6, rawName || 'Protected / Reserve Area', 'protected_area');
    } else if (tags.landuse === 'forest' || tags.natural === 'wood') {
      woodedCount += 1;
      pushUnique(forestFeatures, 6, rawName || 'Wooded / Forest Area', 'forest');
    }

    // Surface Water
    if (tags.waterway === 'river' || tags.waterway === 'stream') {
      waterCounts.rivers_streams += 1;
      pushUnique(waterFeatures, 6, rawName || `Waterway (${tags.waterway})`, 'river');
    } else if (tags.waterway === 'dam' || tags.water === 'reservoir') {
      waterCounts.dams_reservoirs += 1;
      pushUnique(waterFeatures, 6, rawName || 'Dam / Reservoir', 'reservoir');
    } else if (tags.waterway === 'canal') {
      waterCounts.canals += 1;
      pushUnique(waterFeatures, 6, rawName || 'Irrigation Canal', 'canal');
    } else if (tags.natural === 'water' || tags.natural === 'wetland') {
      waterCounts.lakes_wetlands += 1;
      pushUnique(waterFeatures, 6, rawName || 'Lake / Waterbody', 'lake');
    }
  }

  return {
    infra: { counts: infraCounts, features: infraFeatures },
    forest: { protected_count: protectedCount, wooded_count: woodedCount, features: forestFeatures },
    surface_water: { counts: waterCounts, features: waterFeatures },
  };
}

export async function fetchOverpassCombined(
  lat: number,
  lon: number,
  radiusKm = 2
): Promise<{ data: OverpassCombinedResult; stale: boolean }> {
  const radiusM = Math.round(Math.max(500, Math.min(radiusKm, 10)) * 1000);
  const key = `overpass:${lat.toFixed(3)}:${lon.toFixed(3)}:${radiusM}`;

  const res = await geoCache.getOrFetch(key, TTL_MS.LIVE, async () => {
    return overpassSemaphore.run(async () => {
      const ql = `
[out:json][timeout:12];
(
  way(around:${radiusM},${lat},${lon})["highway"~"^(motorway|trunk|primary|secondary)$"];
  nwr(around:${radiusM},${lat},${lon})["railway"~"^(station|rail)$"];
  nwr(around:${radiusM},${lat},${lon})["amenity"="hospital"];
  nwr(around:${radiusM},${lat},${lon})["power"="substation"];
  way(around:${radiusM},${lat},${lon})["landuse"="industrial"];
  nwr(around:${radiusM},${lat},${lon})["landuse"="forest"];
  nwr(around:${radiusM},${lat},${lon})["natural"="wood"];
  nwr(around:${radiusM},${lat},${lon})["boundary"~"^(protected_area|national_park)$"];
  nwr(around:${radiusM},${lat},${lon})["leisure"="nature_reserve"];
  nwr(around:${radiusM},${lat},${lon})["waterway"~"^(river|stream|dam|canal)$"];
  nwr(around:${radiusM},${lat},${lon})["natural"~"^(water|wetland)$"];
);
out center 120;
`.trim();

      const mirrors = getAllowedOverpassMirrors();
      let lastErr: unknown;
      for (const mirror of mirrors) {
        try {
          const payload = await fetchJsonWithTimeout<{
            elements?: Array<{
              type: string;
              lat?: number;
              lon?: number;
              center?: { lat: number; lon: number };
              tags?: Record<string, string>;
            }>;
          }>(mirror, 14000, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `data=${encodeURIComponent(ql)}`,
          });
          const classified = classifyOverpassElements(payload.elements ?? [], lat, lon);
          return { ...classified, mirror_used: mirror };
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error('All Overpass mirrors failed');
    });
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

let lastSoilGridsCallMs = 0;

export async function fetchSoilGrids(
  lat: number,
  lon: number
): Promise<{ data: RawSoilGrids; stale: boolean }> {
  const key = `soilgrids:${lat.toFixed(2)}:${lon.toFixed(2)}`;
  const res = await geoCache.getOrFetch(key, TTL_MS.TERRAIN_SOIL, async () => {
    // Respect ISRIC 5 calls/min fair-use spacing without delaying profile
    const now = Date.now();
    if (now - lastSoilGridsCallMs < 12000) {
      throw new Error('SoilGrids fair-use rate spacing active; using fallback');
    }
    lastSoilGridsCallMs = now;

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
    }>(url, 6000);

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
  });
  return { data: res.value, stale: res.stale };
}

export async function queryDataGovIn(
  resourceId: string,
  filters: Record<string, string> = {},
  limit = 10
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
  }>(url, 10000);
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
      `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation,rain&hourly=soil_moisture_0_to_7cm,soil_temperature_0cm&forecast_days=1`,
      9500
    );
    const list = Array.isArray(raw) ? raw : [raw];
    if (list.length !== coords.length) {
      throw new Error(`Expected ${coords.length} weather grid points, got ${list.length}`);
    }
    return coords.map<LiveSpatialGridPoint>((pt, idx) => {
      const item = list[idx] as {
        current?: {
          wind_speed_10m?: number;
          wind_direction_10m?: number;
          wind_gusts_10m?: number;
          precipitation?: number;
          rain?: number;
        };
        hourly?: {
          soil_moisture_0_to_7cm?: Array<number | null>;
          soil_temperature_0cm?: Array<number | null>;
        };
      };
      const cur = item?.current ?? {};
      const hr = item?.hourly ?? {};
      const sm = hr.soil_moisture_0_to_7cm?.find((v) => typeof v === 'number') ?? null;
      const st = hr.soil_temperature_0cm?.find((v) => typeof v === 'number') ?? null;
      return {
        lat: pt.lat,
        lon: pt.lon,
        wind_speed_kmh: typeof cur.wind_speed_10m === 'number' ? cur.wind_speed_10m : null,
        wind_dir_deg: typeof cur.wind_direction_10m === 'number' ? cur.wind_direction_10m : null,
        wind_gusts_kmh: typeof cur.wind_gusts_10m === 'number' ? cur.wind_gusts_10m : null,
        precipitation_mm:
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
        ? `Open-Meteo Live Precipitation + IMD 36-District Normals (${rows}×${cols})`
        : `Open-Meteo Soil Moisture + NBSS&LUP 36-District Soil Atlas (${rows}×${cols})`;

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

