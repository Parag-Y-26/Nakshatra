import type { AreaProfile, LayerId, LayerResult } from '../types/geo';
import { computeEaqiBreakdown } from './aqi';
import exampleSnapshotsJson from './data/exampleSnapshots.json';
import { MH_DISTRICT_RAINFALL_MM } from './data/mhGeoAtlas';
import { MH_MINERALS_36 } from './data/mhMinerals';
import { computeSlopeAndAspect, resolveDistrict } from './geo';

export interface LayerMeta {
  id: LayerId;
  label: string;
  source: string;
  color: string;
}

export const LAYER_META: LayerMeta[] = [
  { id: 'aqi', label: 'AQI', source: 'CPCB / Open-Meteo', color: '#dc2626' },
  { id: 'wind', label: 'Wind', source: 'Open-Meteo / NASA POWER', color: '#0284c7' },
  { id: 'rainfall', label: 'Rainfall', source: 'IMD / NASA POWER', color: '#2563eb' },
  { id: 'groundwater', label: 'Groundwater', source: 'GSDA Maharashtra (NWDP)', color: '#0d9488' },
  { id: 'minerals', label: 'Minerals', source: 'MH Mining Dept / GSI', color: '#b45309' },
  { id: 'infra', label: 'Infra (public)', source: 'OSM / Bhuvan Built-up', color: '#4f46e5' },
  { id: 'forest', label: 'Forest', source: 'ISRO Bhuvan / OSM', color: '#15803d' },
  { id: 'soil', label: 'Soil type', source: 'SoilGrids / Open-Meteo', color: '#854d0e' },
  { id: 'surface_water', label: 'Surface water', source: 'OSM / India-WRIS', color: '#0369a1' },
  { id: 'crops', label: 'Crops', source: 'Agmarknet / Bhuvan', color: '#65a30d' },
];

export const PRIVACY_NOTICE =
  'Public environmental, physical, and civic datasets only. Strictly excludes 7/12 land records, sale deeds, owner names, and PII.';

export type QuickPickKey = 'waksai' | 'chandrapur' | 'ratnagiri';

export interface QuickPickLocation {
  key: QuickPickKey;
  title: string;
  subtitle: string;
  district: string;
  division: string;
  lat: number;
  lon: number;
  coordsQuery: string;
}

function buildQuickPick(
  key: QuickPickKey,
  title: string,
  regionNote: string,
  lat: number,
  lon: number,
  coordsQuery: string
): QuickPickLocation {
  const resolved = resolveDistrict(lat, lon);
  if (!resolved) {
    throw new Error(`Quick-pick "${key}" (${lat}, ${lon}) failed to resolve inside Maharashtra`);
  }
  return {
    key,
    title,
    subtitle: `${resolved.district.name} · ${regionNote}`,
    district: resolved.district.name,
    division: resolved.district.division,
    lat,
    lon,
    coordsQuery,
  };
}

/**
 * Optional quick-pick coordinate shortcuts that fill the search bar and trigger a normal live fetch.
 * Districts and divisions are derived directly via `resolveDistrict(lat, lon)`:
 * - Waksai: 18.76363, 73.45275 (verified directly against Nominatim OSM node 9083672800)
 * - Chandrapur: 19.9615, 79.2961 (Chandrapur city headquarters)
 * - Ratnagiri: 16.9902, 73.3120 (Ratnagiri town headquarters)
 */
export const QUICK_PICK_LOCATIONS: Record<QuickPickKey, QuickPickLocation> = {
  waksai: buildQuickPick('waksai', 'Waksai', 'Western Ghats', 18.76363, 73.45275, '18.76363, 73.45275'),
  chandrapur: buildQuickPick('chandrapur', 'Chandrapur', 'Vidarbha Minerals', 19.9615, 79.2961, '19.9615, 79.2961'),
  ratnagiri: buildQuickPick('ratnagiri', 'Ratnagiri', 'Konkan Coastal', 16.9902, 73.312, '16.9902, 73.3120'),
};

/**
 * Normalizes a captured offline snapshot at load time so derived values can never drift
 * from source geometry, elevation stencils, EEA 2024 pollutant breakpoints, or district registries:
 * 1. District & division derived from `resolveDistrict(lat, lon)`.
 * 2. Terrain slope, aspect, cardinal direction, and relief derived from the 5-point stencil via `computeSlopeAndAspect(..., 500)`.
 * 3. EAQI & qualitative status label derived from pollutant readings via EEA 2024 `computeEaqiBreakdown(...)`.
 * 4. Rainfall clearly separates NASA POWER 0.5° point climatology (`annual_mm`) from the IMD 30-yr district normal (`imd_district_normal_mm`).
 * 5. Minerals synced with `MH_MINERALS_36` for the resolved district.
 */
function normalizeExampleSnapshot(raw: AreaProfile): AreaProfile {
  const resolved = resolveDistrict(raw.place.lat, raw.place.lon);
  if (!resolved) {
    throw new Error(
      `Snapshot "${raw.place.short_name}" (${raw.place.lat}, ${raw.place.lon}) lies outside Maharashtra`
    );
  }
  const { district, method } = resolved;

  // 1. Derive terrain metrics from the 5-point stencil
  let terrain = raw.terrain;
  if (raw.terrain.value && raw.terrain.value.stencil.length === 5) {
    const byLabel = Object.fromEntries(
      raw.terrain.value.stencil.map((p) => [p.label, p.elevation_m])
    ) as Record<'center' | 'north' | 'south' | 'east' | 'west', number>;
    const computed = computeSlopeAndAspect(
      byLabel.center,
      byLabel.north,
      byLabel.south,
      byLabel.east,
      byLabel.west,
      500
    );
    const centerElev = byLabel.center;
    terrain = {
      ...raw.terrain,
      summary: `${centerElev} m elevation, ${computed.slope_deg}° slope facing ${computed.aspect_cardinal} (relief ${computed.relief_m} m)`,
      value: {
        ...raw.terrain.value,
        elevation_m: centerElev,
        slope_deg: computed.slope_deg,
        aspect_deg: computed.aspect_deg,
        aspect_cardinal: computed.aspect_cardinal,
        relief_m: computed.relief_m,
      },
    };
  }

  // 2. Derive EAQI & status_label from pollutant concentrations via EEA 2024 breakpoints
  let aqi = raw.layers.aqi;
  if (raw.layers.aqi.value) {
    const v = raw.layers.aqi.value;
    const derived = computeEaqiBreakdown({
      pm2_5: v.pm2_5,
      pm10: v.pm10,
      no2: v.no2,
      o3: v.o3,
    });
    const eaqiScore = derived.eaqi ?? v.eaqi;
    const label = derived.eaqi !== null ? derived.status_label : v.status_label;
    aqi = {
      ...raw.layers.aqi,
      summary: `EAQI ${eaqiScore ?? 'N/A'} (${label}) · PM2.5 ${v.pm2_5 ?? 'N/A'} µg/m³, modeled`,
      value: {
        ...v,
        eaqi: eaqiScore,
        status_label: label,
      },
    };
  }

  // 3. Normalize Wind 30-yr climatology to km/h for unified units
  let wind = raw.layers.wind;
  if (raw.layers.wind.value) {
    const w = raw.layers.wind.value;
    const annKmh =
      w.climatology_ann_kmh ??
      (w.climatology_ann_ms !== null ? Math.round(w.climatology_ann_ms * 3.6 * 10) / 10 : null);
    wind = {
      ...raw.layers.wind,
      summary:
        w.speed_10m_kmh !== null
          ? `10m wind ${w.speed_10m_kmh} km/h (gusts ${w.gusts_10m_kmh ?? 'N/A'} km/h, ${w.direction_deg ?? 'N/A'}°)${
              annKmh !== null ? `, 30-yr mean ${annKmh} km/h` : ''
            }`
          : `30-yr mean 2m wind ${annKmh ?? 'N/A'} km/h`,
      value: {
        ...w,
        climatology_ann_kmh: annKmh,
      },
    };
  }

  // 4. Separate NASA POWER point climatology from IMD 1971–2020 (50-yr) district LPA
  let rainfall = raw.layers.rainfall;
  if (raw.layers.rainfall.value) {
    const r = raw.layers.rainfall.value;
    const imdNormal = MH_DISTRICT_RAINFALL_MM[district.id] ?? null;
    rainfall = {
      ...raw.layers.rainfall,
      summary:
        imdNormal !== null
          ? `${r.annual_mm} mm/yr NASA POWER point climatology · ${r.monsoon_pct}% Jun–Sep monsoon share (IMD 1971–2020 50-yr district LPA ${imdNormal} mm/yr)`
          : `${r.annual_mm} mm/yr NASA POWER point climatology · ${r.monsoon_pct}% Jun–Sep monsoon share`,
      value: {
        ...r,
        imd_district_normal_mm: imdNormal,
        climatology_source: 'NASA POWER 0.5° point climatology (1991–2020)',
      },
    };
  }

  // 5. Sync minerals with MH_MINERALS_36 for the resolved district
  let minerals = raw.layers.minerals;
  const distMinerals = MH_MINERALS_36[district.id];
  if (raw.layers.minerals.value && distMinerals) {
    minerals = {
      ...raw.layers.minerals,
      summary: `${distMinerals.belt} · ${distMinerals.minerals.slice(0, 3).join(', ')}`,
      value: {
        ...raw.layers.minerals.value,
        district: distMinerals.district,
        division: district.division,
        belt: distMinerals.belt,
        minerals: [...distMinerals.minerals],
        major_deposits: [...distMinerals.major_deposits],
        notes: distMinerals.notes,
        citations: distMinerals.citations.map((c) => ({ ...c })),
      },
    };
  }

  return {
    ...raw,
    place: {
      ...raw.place,
      district: district.name,
      division: district.division,
    },
    district_summary: {
      district_id: district.id,
      district_name: district.name,
      division: district.division,
      resolution_method: method,
    },
    terrain,
    layers: {
      ...raw.layers,
      aqi,
      wind,
      rainfall,
      minerals,
    },
  };
}

const RAW_EXAMPLE_SNAPSHOTS = exampleSnapshotsJson as unknown as Record<
  QuickPickKey,
  AreaProfile
>;

/**
 * Captured offline example snapshots generated by `scripts/capture-snapshot.ts`
 * directly via `buildAreaProfile()` and normalized at load time from authoritative
 * boundary polygons, elevation stencils, EEA 2024 breakpoints, and district registries.
 */
export const EXAMPLE_SNAPSHOTS: Record<QuickPickKey, AreaProfile> = {
  waksai: normalizeExampleSnapshot(RAW_EXAMPLE_SNAPSHOTS.waksai),
  chandrapur: normalizeExampleSnapshot(RAW_EXAMPLE_SNAPSHOTS.chandrapur),
  ratnagiri: normalizeExampleSnapshot(RAW_EXAMPLE_SNAPSHOTS.ratnagiri),
};

function createEmptyLayer<T>(layer: LayerResult<T>['layer']): LayerResult<T> {
  return {
    layer,
    status: 'no_data',
    summary: 'Search a place or click on the map to fetch live data.',
    value: null,
    provenance: {
      source: 'Not fetched yet',
      url: '',
      kind: 'inferred',
      retrieved_at: '',
      as_of: null,
      license: 'N/A',
      confidence: 'low',
    },
    warnings: [],
  };
}

/**
 * Empty initial boot state containing zero hard-coded "live" measurements.
 */
export function createEmptyProfile(): AreaProfile {
  return {
    place: {
      display_name: 'Search a Maharashtra town, PIN, or click the map',
      short_name: 'Search a place in Maharashtra',
      district: 'Maharashtra',
      division: 'Maharashtra',
      lat: 19.076,
      lon: 74.75,
      bbox: [15.6, 72.6, 22.1, 80.95],
      source: 'Idle (no location fetched yet)',
      confidence: 'low',
    },
    district_summary: null,
    radius_km: 2,
    generated_at: '',
    duration_ms: 0,
    terrain: createEmptyLayer('terrain'),
    layers: {
      aqi: createEmptyLayer('aqi'),
      wind: createEmptyLayer('wind'),
      rainfall: createEmptyLayer('rainfall'),
      groundwater: createEmptyLayer('groundwater'),
      minerals: createEmptyLayer('minerals'),
      infra: createEmptyLayer('infra'),
      forest: createEmptyLayer('forest'),
      soil: createEmptyLayer('soil'),
      surface_water: createEmptyLayer('surface_water'),
      crops: createEmptyLayer('crops'),
    },
    markers: [],
    privacy_notice: PRIVACY_NOTICE,
  };
}
