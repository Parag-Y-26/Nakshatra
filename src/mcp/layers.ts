import type {
  AqiValue,
  AreaProfile,
  CropsValue,
  ForestValue,
  GroundwaterValue,
  InfraValue,
  LayerResult,
  MapMarker,
  MineralsValue,
  PlaceCandidate,
  RainfallValue,
  SoilValue,
  SurfaceWaterValue,
  TerrainValue,
  WindValue,
} from '../types/geo';
import { classifyEaqiLabel, computeEaqi } from './aqi';
import { isAbortOrTimeoutError } from './cache';
import {
  fetchNasaPowerClimatology,
  fetchOpenMeteoAqi,
  fetchOpenMeteoElevations,
  fetchOpenMeteoWeather,
  fetchOverpassCombined,
  fetchSoilGrids,
  geocodeMaharashtra,
  queryDataGovIn,
  type OverpassCombinedResult,
  type RawNasaPower,
  type RawOpenMeteoWeather,
} from './clients';
import type { DistrictRecord } from './data/mhDistricts';
import {
  MH_DISTRICT_RAINFALL_MM,
  MH_MAJOR_RIVERS,
  MH_WATER_BODIES,
} from './data/mhGeoAtlas';
import { MH_MINERALS_36 } from './data/mhMinerals';
import { MH_SOIL_BY_DISTRICT } from './data/mhSoilByDistrict';
import {
  buildFivePointStencil,
  computeSlopeAndAspect,
  haversineKm,
  resolveDistrict,
} from './geo';
import { PRIVACY_NOTICE } from './presets';

export { classifyEaqiLabel, computeEaqi };

/**
 * Legacy district names still indexed by Agmarknet (data.gov.in resource 9ef84268-...).
 * When a renamed Maharashtra district returns 0 rows, we retry with its legacy name.
 */
export const LEGACY_DISTRICT_NAMES: Readonly<Record<string, string>> = {
  Ahilyanagar: 'Ahmednagar',
  'Chhatrapati Sambhajinagar': 'Aurangabad',
  Dharashiv: 'Osmanabad',
};

export function hasNearbyIrrigationEvidence(
  lat: number,
  lon: number,
  surfaceWaterFeatures: ReadonlyArray<{ category?: string }> = []
): boolean {
  if (surfaceWaterFeatures.length > 0) return true;
  for (const wb of MH_WATER_BODIES) {
    if (haversineKm(lat, lon, wb.lat, wb.lon) <= Math.max(15, wb.radiusKm)) {
      return true;
    }
  }
  for (const river of MH_MAJOR_RIVERS) {
    for (const [rLat, rLon] of river.coords) {
      if (haversineKm(lat, lon, rLat, rLon) <= 12) {
        return true;
      }
    }
  }
  return false;
}

function resolveDistrictForPoint(place: PlaceCandidate): DistrictRecord | null {
  return resolveDistrict(place.lat, place.lon)?.district ?? null;
}

export function inferMaharashtraSoilClass(
  clayPct: number | null,
  sandPct: number | null,
  ph: number | null,
  division: string
): string {
  if (division === 'Konkan' && (ph === null || ph < 6.4)) {
    return 'Lateritic Soil (Coastal Konkan) (inferred)';
  }
  if (clayPct !== null && clayPct >= 42 && (ph === null || ph >= 7.0)) {
    return 'Deep Black Cotton Soil (Regur / Vertisol) (inferred)';
  }
  if (clayPct !== null && clayPct >= 30 && sandPct !== null && sandPct < 45) {
    return 'Medium Black / Deccan Clay-Loam (inferred)';
  }
  if (sandPct !== null && sandPct >= 50) {
    return 'Coarse Sandy-Loam / Alluvial Soil (inferred)';
  }
  return 'Mixed Maharashtra Reddish-Brown / Loamy Soil (inferred)';
}

export function inferCropSuitability(
  annualMm: number,
  monsoonPct: number,
  elevationM: number,
  division: string,
  agroZone: string,
  hasIrrigationEvidence = false
): Omit<CropsValue, 'mandi_status' | 'mandi_records'> {
  // Coastal mango / cashew / coconut strictly require Konkan low-elevation coastal belt
  if (division === 'Konkan' && elevationM < 300) {
    return {
      dominant_crops: ['Alphonso Mango & Horticulture', 'Cashew', 'Coconut', 'Kharif Paddy'],
      kharif_suitable: ['Paddy (Rice)', 'Finger Millet (Nachni)', 'Kokum'],
      rabi_suitable: ['Horse Gram (Kulith)', 'Cowpea (Chavli)', 'Irrigated Vegetables'],
      season_summary: `Konkan coastal low-elevation horticulture & paddy system (${monsoonPct}% Jun–Sep monsoon share)`,
      agro_climatic_zone: agroZone,
    };
  }

  // High-rainfall paddy / sugarcane strictly require annualMm >= 1200 (never triggered by elevation alone)
  if (annualMm >= 1200) {
    return {
      dominant_crops: ['Paddy (Rice)', 'Sugarcane', 'Soybean', 'Vegetables'],
      kharif_suitable: ['Paddy (Rice)', 'Soybean', 'Maize', 'Finger Millet'],
      rabi_suitable: ['Wheat', 'Gram (Harbhara)', 'Onion & Vegetables'],
      season_summary: `High-rainfall / sub-montane Kharif paddy-soybean system (${monsoonPct}% monsoon share)`,
      agro_climatic_zone: agroZone,
    };
  }

  // Rain-shadow guard (< 800 mm/yr): never suggest paddy; sugarcane only with irrigation evidence
  if (annualMm < 800) {
    const dominant = hasIrrigationEvidence
      ? ['Jowar (Sorghum)', 'Bajra', 'Tur & Gram', 'Irrigated Sugarcane']
      : ['Jowar (Sorghum)', 'Bajra', 'Tur (Pigeon Pea)', 'Gram (Harbhara)'];
    return {
      dominant_crops: dominant,
      kharif_suitable: ['Bajra (Pearl Millet)', 'Tur (Pigeon Pea)', 'Moong / Urad', 'Sunflower'],
      rabi_suitable: hasIrrigationEvidence
        ? ['Rabi Jowar', 'Gram (Harbhara)', 'Irrigated Sugarcane', 'Onion']
        : ['Rabi Jowar', 'Gram (Harbhara)', 'Safflower', 'Onion'],
      season_summary: hasIrrigationEvidence
        ? `Rain-shadow dryland & canal/reservoir-irrigated plateau system (${monsoonPct}% monsoon share)`
        : `Rain-shadow semi-arid Kharif/Rabi dryland millet & pulse system (${monsoonPct}% monsoon share)`,
      agro_climatic_zone: agroZone,
    };
  }

  // Moderate rainfall (800–1199 mm/yr)
  if (division === 'Nagpur' || division === 'Amravati') {
    const dominant =
      division === 'Nagpur' && annualMm >= 1100
        ? ['Cotton', 'Soybean', 'Tur (Pigeon Pea)', 'Paddy (East Vidarbha)']
        : ['Cotton', 'Soybean', 'Tur (Pigeon Pea)', 'Jowar'];
    return {
      dominant_crops: dominant,
      kharif_suitable: ['Cotton', 'Soybean', 'Tur', 'Jowar'],
      rabi_suitable: ['Gram (Chana)', 'Wheat', 'Linseed'],
      season_summary: `Vidarbha black-soil cotton/soybean & pulse system (${monsoonPct}% monsoon share)`,
      agro_climatic_zone: agroZone,
    };
  }

  const plateauDominant = hasIrrigationEvidence
    ? ['Jowar (Sorghum)', 'Soybean', 'Tur & Gram', 'Irrigated Sugarcane']
    : ['Jowar (Sorghum)', 'Bajra', 'Soybean', 'Tur & Gram'];
  return {
    dominant_crops: plateauDominant,
    kharif_suitable: ['Soybean', 'Bajra', 'Tur (Pigeon Pea)', 'Cotton'],
    rabi_suitable: ['Rabi Jowar', 'Gram (Harbhara)', 'Safflower', 'Onion'],
    season_summary: hasIrrigationEvidence
      ? `Deccan plateau moderate-rainfall & river/reservoir-irrigated system (${monsoonPct}% monsoon share)`
      : `Deccan plateau moderate-rainfall Kharif/Rabi dryland system (${monsoonPct}% monsoon share)`,
    agro_climatic_zone: agroZone,
  };
}

export async function resolvePlace(
  placeOrCoords: string,
  radiusKm = 2,
  signal?: AbortSignal
): Promise<{ place: PlaceCandidate; candidates: PlaceCandidate[]; warnings: string[] }> {
  const res = await geocodeMaharashtra(placeOrCoords, radiusKm, signal);
  if (res.candidates.length === 0) {
    throw new Error(
      `No Maharashtra location found for "${placeOrCoords}". Try a district, town, 6-digit PIN, or lat,lon.`
    );
  }
  return { place: res.candidates[0], candidates: res.candidates, warnings: res.warnings };
}

export async function buildTerrainLayer(
  place: PlaceCandidate,
  signal?: AbortSignal
): Promise<LayerResult<TerrainValue>> {
  const now = new Date().toISOString();
  const stencilCoords = buildFivePointStencil(place.lat, place.lon, 500);
  try {
    const { elevations, stale } = await fetchOpenMeteoElevations(stencilCoords, signal);
    const [center, north, south, east, west] = elevations;
    const slopeInfo = computeSlopeAndAspect(center, north, south, east, west, 500);
    return {
      layer: 'terrain',
      status: 'ok',
      summary: `${center} m elevation, ${slopeInfo.slope_deg}° slope facing ${slopeInfo.aspect_cardinal} (relief ${slopeInfo.relief_m} m)`,
      value: {
        elevation_m: center,
        ...slopeInfo,
        stencil: stencilCoords.map((pt, idx) => ({
          ...pt,
          elevation_m: elevations[idx],
        })),
      },
      provenance: {
        source: 'Open-Meteo Elevation (Copernicus DEM 90m)',
        url: 'https://api.open-meteo.com/v1/elevation',
        kind: 'modeled',
        retrieved_at: now,
        as_of: '2024',
        license: 'CC BY 4.0 / Copernicus DEM',
        confidence: 'high',
        stale,
      },
      warnings: stale ? ['Served stale cached DEM elevation'] : [],
    };
  } catch (err) {
    const timedOut = Boolean(signal?.aborted) || isAbortOrTimeoutError(err);
    return {
      layer: 'terrain',
      status: timedOut ? 'timeout' : 'error',
      summary: timedOut ? 'Elevation request timed out' : 'Elevation service unavailable',
      value: null,
      provenance: {
        source: 'Open-Meteo Elevation (Copernicus DEM 90m)',
        url: 'https://api.open-meteo.com/v1/elevation',
        kind: 'modeled',
        retrieved_at: now,
        as_of: null,
        license: 'CC BY 4.0 / Copernicus DEM',
        confidence: 'low',
      },
      warnings: [err instanceof Error ? err.message : 'Elevation fetch failed'],
    };
  }
}

export async function buildAqiLayer(
  place: PlaceCandidate,
  signal?: AbortSignal
): Promise<LayerResult<AqiValue>> {
  const now = new Date().toISOString();
  try {
    const { data, stale } = await fetchOpenMeteoAqi(place.lat, place.lon, signal);
    const eaqi =
      data.european_aqi ??
      computeEaqi({
        pm2_5: data.pm2_5,
        pm10: data.pm10,
        no2: data.nitrogen_dioxide,
        o3: data.ozone,
      });
    const label = classifyEaqiLabel(eaqi);
    const warnings = ['No CPCB station verified within 25 km; value is CAMS modeled, not measured.'];
    if (stale) warnings.push('Served stale cached AQI value.');
    return {
      layer: 'aqi',
      status: 'ok',
      summary: `EAQI ${eaqi ?? 'N/A'} (${label}) · PM2.5 ${data.pm2_5 ?? 'N/A'} µg/m³, modeled`,
      value: {
        eaqi,
        pm2_5: data.pm2_5,
        pm10: data.pm10,
        no2: data.nitrogen_dioxide,
        o3: data.ozone,
        status_label: label,
        cpcb_station_note: 'Zero-key CAMS modeled surface AQI.',
      },
      provenance: {
        source: 'Open-Meteo Air Quality (CAMS)',
        url: 'https://air-quality-api.open-meteo.com/v1/air-quality',
        kind: 'modeled',
        retrieved_at: now,
        as_of: data.time,
        license: 'CC BY 4.0 / Copernicus CAMS',
        confidence: 'medium',
        stale,
      },
      warnings,
    };
  } catch (err) {
    const timedOut = Boolean(signal?.aborted) || isAbortOrTimeoutError(err);
    return {
      layer: 'aqi',
      status: timedOut ? 'timeout' : 'error',
      summary: timedOut ? 'AQI request timed out' : 'AQI feed unavailable',
      value: null,
      provenance: {
        source: 'Open-Meteo Air Quality (CAMS)',
        url: 'https://air-quality-api.open-meteo.com/v1/air-quality',
        kind: 'modeled',
        retrieved_at: now,
        as_of: null,
        license: 'CC BY 4.0 / Copernicus CAMS',
        confidence: 'low',
      },
      warnings: [err instanceof Error ? err.message : 'AQI request failed'],
    };
  }
}

export function buildWindLayer(
  wx: { data: RawOpenMeteoWeather; stale: boolean } | null,
  nasa: { data: RawNasaPower; stale: boolean } | null,
  timedOut = false
): LayerResult<WindValue> {
  const now = new Date().toISOString();
  if (!wx && !nasa) {
    return {
      layer: 'wind',
      status: timedOut ? 'timeout' : 'error',
      summary: timedOut ? 'Wind providers timed out' : 'Wind providers unavailable',
      value: null,
      provenance: {
        source: 'Open-Meteo Forecast + NASA POWER',
        url: 'https://api.open-meteo.com/v1/forecast',
        kind: 'modeled',
        retrieved_at: now,
        as_of: null,
        license: 'CC BY 4.0 / NASA Open Data',
        confidence: 'low',
      },
      warnings: [
        timedOut
          ? 'Wind providers exceeded request deadline'
          : 'Both Open-Meteo and NASA POWER failed for wind',
      ],
    };
  }
  const s10 = wx?.data.wind_speed_10m ?? null;
  const g10 = wx?.data.wind_gusts_10m ?? null;
  const dir = wx?.data.wind_direction_10m ?? null;
  const s80 = wx?.data.wind_speed_80m ?? null;
  const ann = nasa?.data.wind_ann_ms ?? null;
  const annKmh = ann !== null ? Math.round(ann * 3.6 * 10) / 10 : null;
  const warnings: string[] = [];
  if (!wx) warnings.push('Live wind unavailable; showing NASA POWER 30-year climatology only.');
  if (!nasa) warnings.push('NASA POWER 30-year wind climatology unavailable.');
  if (wx?.stale || nasa?.stale) warnings.push('Served stale cached wind data.');

  return {
    layer: 'wind',
    status: wx && nasa ? 'ok' : 'partial',
    summary:
      s10 !== null
        ? `10m wind ${s10} km/h (gusts ${g10 ?? 'N/A'} km/h, ${dir ?? 'N/A'}°)${
            annKmh !== null ? `, 30-yr mean ${annKmh} km/h` : ''
          }`
        : `30-yr mean 2m wind ${annKmh ?? 'N/A'} km/h`,
    value: {
      speed_10m_kmh: s10,
      gusts_10m_kmh: g10,
      direction_deg: dir,
      speed_80m_kmh: s80,
      climatology_ann_ms: ann,
      climatology_ann_kmh: annKmh,
    },
    provenance: {
      source: 'Open-Meteo Forecast + NASA POWER Climatology',
      url: 'https://api.open-meteo.com/v1/forecast',
      kind: wx ? 'modeled' : 'climatology',
      retrieved_at: now,
      as_of: wx?.data.time ?? '1991-2020 normal',
      license: 'CC BY 4.0 / NASA Open Data',
      confidence: wx ? 'high' : 'medium',
      stale: Boolean(wx?.stale || nasa?.stale),
    },
    warnings,
  };
}

export function buildRainfallLayer(
  nasa: { data: RawNasaPower; stale: boolean } | null,
  timedOut = false,
  districtId?: string | null
): LayerResult<RainfallValue> {
  const now = new Date().toISOString();
  if (!nasa) {
    return {
      layer: 'rainfall',
      status: timedOut ? 'timeout' : 'error',
      summary: timedOut
        ? 'NASA POWER rainfall climatology timed out'
        : 'NASA POWER rainfall climatology unavailable',
      value: null,
      provenance: {
        source: 'NASA POWER 30-Year Agro-Climatology',
        url: 'https://power.larc.nasa.gov/api/temporal/climatology/point',
        kind: 'climatology',
        retrieved_at: now,
        as_of: null,
        license: 'NASA Open Data Policy',
        confidence: 'low',
      },
      warnings: ['NASA POWER request timed out or failed'],
    };
  }
  const d = nasa.data;
  const imdNormal = districtId ? (MH_DISTRICT_RAINFALL_MM[districtId] ?? null) : null;
  const warnings: string[] = [];
  if (nasa.stale) warnings.push('Served stale cached NASA POWER climatology.');
  return {
    layer: 'rainfall',
    status: 'ok',
    summary:
      imdNormal !== null
        ? `${d.annual_mm} mm/yr NASA POWER point climatology · ${d.monsoon_pct}% Jun–Sep monsoon share (IMD 1971–2020 50-yr district LPA ${imdNormal} mm/yr)`
        : `${d.annual_mm} mm/yr NASA POWER point climatology · ${d.monsoon_pct}% Jun–Sep monsoon share`,
    value: {
      annual_mm: d.annual_mm,
      monsoon_mm: d.monsoon_mm,
      monsoon_pct: d.monsoon_pct,
      monthly_mm: d.monthly_mm,
      mean_temp_c: d.mean_temp_c,
      imd_district_normal_mm: imdNormal,
      climatology_source: 'NASA POWER 0.5° point climatology (1991–2020)',
    },
    provenance: {
      source: 'NASA POWER 30-Year Agro-Climatology',
      url: 'https://power.larc.nasa.gov/api/temporal/climatology/point',
      kind: 'climatology',
      retrieved_at: now,
      as_of: '1991-2020 normal',
      license: 'NASA Open Data Policy',
      confidence: 'high',
      stale: nasa.stale,
    },
    warnings,
  };
}

export function buildGroundwaterLayer(place: PlaceCandidate): LayerResult<GroundwaterValue> {
  const now = new Date().toISOString();
  const dist = resolveDistrictForPoint(place);
  if (!dist) {
    return {
      layer: 'groundwater',
      status: 'no_data',
      summary: 'Coordinates fall outside Maharashtra — no GSDA district aquifer assigned',
      value: null,
      provenance: {
        source: 'GSDA Maharashtra / CGWB Aquifer Registry',
        url: 'https://nwdp.nwic.gov.in/',
        kind: 'cited',
        retrieved_at: now,
        as_of: null,
        license: 'NDSAP India',
        confidence: 'low',
      },
      warnings: [
        `Coordinates (${place.lat}, ${place.lon}) are outside all 36 Maharashtra district polygons; district-keyed groundwater metadata was not assigned.`,
      ],
    };
  }
  return {
    layer: 'groundwater',
    status: 'partial',
    summary: `${dist.aquifer} · regional aquifer metadata (no live well-telemetry client implemented)`,
    value: {
      agency: 'GSDA Maharashtra (NWDP Telemetry) / CGWB',
      aquifer: dist.aquifer,
      nearest_station: null,
      distance_km: null,
      water_level_mbgl: null,
      telemetry_available: false,
      reason: 'no_live_client_implemented',
    },
    provenance: {
      source: 'GSDA Maharashtra / CGWB Aquifer Registry',
      url: 'https://nwdp.nwic.gov.in/',
      kind: 'cited',
      retrieved_at: now,
      as_of: null,
      license: 'NDSAP India',
      confidence: 'medium',
    },
    warnings: [
      'No live NWDP / India-WRIS station telemetry HTTP client is implemented; returning cited regional aquifer metadata without fabricating well depth.',
    ],
  };
}

export function buildMineralsLayer(place: PlaceCandidate): LayerResult<MineralsValue> {
  const now = new Date().toISOString();
  const dist = resolveDistrictForPoint(place);
  if (!dist) {
    return {
      layer: 'minerals',
      status: 'no_data',
      summary: 'Coordinates fall outside Maharashtra — no DGM Maharashtra mineral belt assigned',
      value: null,
      provenance: {
        source: 'DGM Maharashtra, IBM Yearbook & GSI Bhukosh',
        url: 'https://mahadgm.gov.in/',
        kind: 'cited',
        retrieved_at: now,
        as_of: 'DGM/IBM Registry',
        license: 'Government of Maharashtra Public Reference',
        confidence: 'low',
      },
      warnings: [
        `Coordinates (${place.lat}, ${place.lon}) are outside all 36 Maharashtra district polygons; district-keyed mineral belt data was not assigned.`,
      ],
    };
  }
  const entry = MH_MINERALS_36[dist.id];
  if (!entry) {
    return {
      layer: 'minerals',
      status: 'no_data',
      summary: `No mineral registry record for ${dist.name}`,
      value: null,
      provenance: {
        source: 'DGM Maharashtra, IBM Yearbook & GSI Bhukosh',
        url: 'https://mahadgm.gov.in/',
        kind: 'cited',
        retrieved_at: now,
        as_of: 'DGM/IBM Registry',
        license: 'Government of Maharashtra Public Reference',
        confidence: 'low',
      },
      warnings: [`No mineral record found for district "${dist.id}".`],
    };
  }
  return {
    layer: 'minerals',
    status: 'ok',
    summary: `${entry.belt} · ${entry.minerals.slice(0, 3).join(', ')}`,
    value: {
      district: entry.district,
      division: dist.division,
      belt: entry.belt,
      minerals: entry.minerals,
      major_deposits: entry.major_deposits,
      notes: entry.notes,
      citations: entry.citations,
    },
    provenance: {
      source: 'DGM Maharashtra, IBM Yearbook & GSI Bhukosh',
      url: 'https://mahadgm.gov.in/',
      kind: 'cited',
      retrieved_at: now,
      as_of: 'DGM/IBM Registry',
      license: 'Government of Maharashtra Public Reference',
      confidence: 'high',
    },
    warnings: [],
  };
}

export function buildInfraLayer(
  overpass: { data: OverpassCombinedResult; stale: boolean } | null,
  timedOut = false
): LayerResult<InfraValue> {
  const now = new Date().toISOString();
  if (!overpass) {
    return {
      layer: 'infra',
      status: timedOut ? 'timeout' : 'no_data',
      summary: 'Overpass timed out; inspect ISRO Bhuvan 1:50K built-up WMS overlay',
      value: {
        summary: 'Public infrastructure features unavailable from Overpass timeout; check Bhuvan WMS overlay.',
        counts: { highways: 0, railways: 0, hospitals: 0, substations: 0, industrial: 0 },
        bhuvan_class: 'Inspect ISRO Bhuvan 1:50K WMS',
        features: [],
        truncated: false,
        ownership_disclaimer: PRIVACY_NOTICE,
      },
      provenance: {
        source: 'OpenStreetMap Overpass + ISRO Bhuvan LULC',
        url: 'https://overpass-api.de/api/interpreter',
        kind: 'mapped',
        retrieved_at: now,
        as_of: null,
        license: 'ODbL 1.0',
        confidence: 'low',
      },
      warnings: ['OSM Overpass mirrors timed out or rate-limited; try smaller radius or retry shortly.'],
    };
  }
  const { counts, features, truncated } = overpass.data.infra;
  const total =
    counts.highways + counts.railways + counts.hospitals + counts.substations + counts.industrial;
  const topNames = features
    .slice(0, 3)
    .map((f) => f.name)
    .join(', ');
  const warnings: string[] = [];
  if (overpass.stale) warnings.push('Served stale cached Overpass infrastructure result.');
  if (truncated) warnings.push('Overpass infrastructure query reached per-category feature cap (truncated).');
  return {
    layer: 'infra',
    status: total > 0 ? 'ok' : 'no_data',
    summary:
      total > 0
        ? `${total} public features mapped (${topNames || 'highways/rail/civic'})${truncated ? ' · truncated' : ''}`
        : 'No major highways, rail, hospitals, or MIDC nodes mapped in search radius',
    value: {
      summary:
        total > 0
          ? `${counts.highways} highway segments, ${counts.railways} rail nodes, ${counts.hospitals} hospitals, ${counts.substations} substations, ${counts.industrial} industrial zones`
          : 'No mapped major public infrastructure inside radius; inspect ISRO Bhuvan WMS.',
      counts,
      bhuvan_class: 'ISRO Bhuvan 1:50K LULC Built-up Overlay',
      features,
      truncated,
      ownership_disclaimer: PRIVACY_NOTICE,
    },
    provenance: {
      source: 'OpenStreetMap Overpass + ISRO Bhuvan LULC',
      url: overpass.data.mirror_used,
      kind: 'mapped',
      retrieved_at: now,
      as_of: now,
      license: 'ODbL 1.0 / ISRO Bhuvan',
      confidence: total > 0 ? 'high' : 'medium',
      stale: overpass.stale,
    },
    warnings,
  };
}

export function buildForestLayer(
  overpass: { data: OverpassCombinedResult; stale: boolean } | null,
  timedOut = false
): LayerResult<ForestValue> {
  const now = new Date().toISOString();
  const protectedCount = overpass?.data.forest.protected_count ?? 0;
  const woodedCount = overpass?.data.forest.wooded_count ?? 0;
  const features = overpass?.data.forest.features ?? [];
  const truncated = overpass?.data.forest.truncated ?? false;
  const total = protectedCount + woodedCount;
  const warnings: string[] = [];
  if (!overpass) {
    warnings.push('OSM Overpass timed out; check Bhuvan WMS overlay availability.');
  }
  if (truncated) {
    warnings.push('Overpass forest query reached per-category feature cap (truncated).');
  }

  return {
    layer: 'forest',
    status: overpass ? (total > 0 ? 'ok' : 'partial') : timedOut ? 'timeout' : 'partial',
    summary:
      total > 0
        ? `${protectedCount} protected areas, ${woodedCount} wooded/forest polygons + ISRO Bhuvan WMS${truncated ? ' · truncated' : ''}`
        : 'No OSM forest polygons in radius; inspect ISRO Bhuvan 1:50K LULC WMS overlay',
    value: {
      summary:
        total > 0
          ? `${protectedCount} protected/reserve features and ${woodedCount} mapped wooded polygons nearby.`
          : 'No OSM forest/park polygons inside radius; inspect ISRO Bhuvan 1:50K LULC WMS if available.',
      protected_count: protectedCount,
      wooded_count: woodedCount,
      bhuvan_layer: 'lulc:MH_LULC50K_1516',
      wms_url: 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/lulc/wms',
      features,
      truncated,
    },
    provenance: {
      source: 'ISRO Bhuvan 1:50K LULC + OpenStreetMap',
      url: 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/lulc/wms',
      kind: 'mapped',
      retrieved_at: now,
      as_of: '2015–16 WMS / Live OSM',
      license: 'ISRO Bhuvan / ODbL 1.0',
      confidence: total > 0 ? 'high' : 'medium',
      stale: overpass?.stale ?? false,
    },
    warnings,
  };
}

export async function buildSoilLayer(
  place: PlaceCandidate,
  wx: { data: RawOpenMeteoWeather; stale: boolean } | null,
  providerMode: 'soilgrids_open_meteo' | 'nbss_district' = 'soilgrids_open_meteo',
  signal?: AbortSignal
): Promise<LayerResult<SoilValue>> {
  const now = new Date().toISOString();
  const dist = resolveDistrictForPoint(place);
  const fallback = dist ? MH_SOIL_BY_DISTRICT[dist.id] ?? null : null;
  const moisture = wx?.data.soil_moisture_0_to_1cm ?? null;
  const temp0 = wx?.data.soil_temperature_0cm ?? null;

  if (providerMode === 'nbss_district') {
    if (!dist || !fallback) {
      return {
        layer: 'soil',
        status: 'no_data',
        summary: 'Coordinates fall outside Maharashtra — no NBSS&LUP Maharashtra district soil fallback assigned',
        value: null,
        provenance: {
          source: 'NBSS&LUP 36-District Soil Survey + Open-Meteo Soil',
          url: 'https://api.open-meteo.com/v1/forecast',
          kind: 'inferred',
          retrieved_at: now,
          as_of: wx?.data.time ?? null,
          license: 'CC BY 4.0 / Public Reference',
          confidence: 'low',
        },
        warnings: [
          `Coordinates (${place.lat}, ${place.lon}) are outside all 36 Maharashtra district polygons; district soil survey fallback was not assigned.`,
        ],
      };
    }
    return {
      layer: 'soil',
      status: 'ok',
      summary: `${fallback.inferred_class} (NBSS&LUP district survey)${
        moisture !== null ? ` · live moisture ${moisture} m³/m³` : ''
      }`,
      value: {
        inferred_class: `${fallback.inferred_class} (inferred)`,
        texture_label: fallback.texture_label,
        clay_pct: fallback.clay_pct,
        sand_pct: fallback.sand_pct,
        silt_pct: fallback.silt_pct,
        ph: fallback.typical_ph,
        soc_g_kg: null,
        moisture_m3_m3: moisture,
        temp_0cm_c: temp0,
        data_tier: 'district_fallback',
      },
      provenance: {
        source: 'NBSS&LUP 36-District Soil Survey + Open-Meteo Soil',
        url: 'https://api.open-meteo.com/v1/forecast',
        kind: 'inferred',
        retrieved_at: now,
        as_of: wx?.data.time ?? null,
        license: 'CC BY 4.0 / Public Reference',
        confidence: 'medium',
      },
      warnings: [
        'Using selected NBSS&LUP district soil profile paired with live Open-Meteo surface moisture.',
      ],
    };
  }

  try {
    const sg = await fetchSoilGrids(place.lat, place.lon, signal);
    const inferred = inferMaharashtraSoilClass(
      sg.data.clay_pct,
      sg.data.sand_pct,
      sg.data.ph,
      dist?.division ?? 'Outside Maharashtra'
    );
    const warnings = [
      'Maharashtra soil class (Regur/Lateritic/Loam) is inferred from 0–5 cm texture; SoilGrids does not directly classify regional soil series.',
    ];
    if (!dist) {
      warnings.push(
        `Coordinates (${place.lat}, ${place.lon}) are outside all 36 Maharashtra district polygons; SoilGrids point data returned without Maharashtra district classification.`
      );
    }
    return {
      layer: 'soil',
      status: 'ok',
      summary: `${inferred} · clay ${sg.data.clay_pct ?? 'N/A'}%, pH ${sg.data.ph ?? 'N/A'}${
        moisture !== null ? `, moisture ${moisture} m³/m³` : ''
      }`,
      value: {
        inferred_class: inferred,
        texture_label:
          fallback?.texture_label ??
          `Clay ${sg.data.clay_pct ?? 'N/A'}% · Sand ${sg.data.sand_pct ?? 'N/A'}% · Silt ${sg.data.silt_pct ?? 'N/A'}%`,
        clay_pct: sg.data.clay_pct,
        sand_pct: sg.data.sand_pct,
        silt_pct: sg.data.silt_pct,
        ph: sg.data.ph,
        soc_g_kg: sg.data.soc_g_kg,
        moisture_m3_m3: moisture,
        temp_0cm_c: temp0,
        data_tier: 'soilgrids_v2',
      },
      provenance: {
        source: 'ISRIC SoilGrids v2.0 (0–5 cm) + Open-Meteo Soil',
        url: 'https://rest.isric.org/soilgrids/v2.0/properties/query',
        kind: 'inferred',
        retrieved_at: now,
        as_of: wx?.data.time ?? 'SoilGrids v2.0',
        license: 'CC BY 4.0',
        confidence: 'low',
        stale: sg.stale,
      },
      warnings,
    };
  } catch {
    if (!dist || !fallback) {
      return {
        layer: 'soil',
        status: moisture !== null ? 'partial' : 'no_data',
        summary:
          moisture !== null
            ? `Outside Maharashtra · live Open-Meteo surface moisture ${moisture} m³/m³ only`
            : 'SoilGrids unavailable and coordinates fall outside Maharashtra',
        value:
          moisture !== null
            ? {
                inferred_class: 'Outside Maharashtra (no district fallback)',
                texture_label: 'Unavailable (SoilGrids offline, outside Maharashtra)',
                clay_pct: null,
                sand_pct: null,
                silt_pct: null,
                ph: null,
                soc_g_kg: null,
                moisture_m3_m3: moisture,
                temp_0cm_c: temp0,
                data_tier: 'open_meteo_only',
              }
            : null,
        provenance: {
          source: 'Open-Meteo Surface Soil (SoilGrids unavailable)',
          url: 'https://api.open-meteo.com/v1/forecast',
          kind: 'modeled',
          retrieved_at: now,
          as_of: wx?.data.time ?? null,
          license: 'CC BY 4.0',
          confidence: 'low',
        },
        warnings: [
          `SoilGrids v2.0 unavailable and coordinates (${place.lat}, ${place.lon}) are outside all 36 Maharashtra district polygons; no district soil fallback was assigned.`,
        ],
      };
    }

    return {
      layer: 'soil',
      status: 'partial',
      summary: `${fallback.inferred_class} (district fallback)${
        moisture !== null ? ` · live moisture ${moisture} m³/m³` : ''
      }`,
      value: {
        inferred_class: `${fallback.inferred_class} (inferred)`,
        texture_label: fallback.texture_label,
        clay_pct: fallback.clay_pct,
        sand_pct: fallback.sand_pct,
        silt_pct: fallback.silt_pct,
        ph: fallback.typical_ph,
        soc_g_kg: null,
        moisture_m3_m3: moisture,
        temp_0cm_c: temp0,
        data_tier: 'district_fallback',
      },
      provenance: {
        source: 'NBSS&LUP District Soil Fallback + Open-Meteo Soil',
        url: 'https://rest.isric.org/soilgrids/v2.0/properties/query',
        kind: 'inferred',
        retrieved_at: now,
        as_of: wx?.data.time ?? null,
        license: 'CC BY 4.0 / Public Reference',
        confidence: 'low',
      },
      warnings: [
        'SoilGrids v2.0 unavailable or rate-spaced; served NBSS&LUP district fallback table plus live Open-Meteo soil moisture.',
      ],
    };
  }
}

export function buildSurfaceWaterLayer(
  place: PlaceCandidate,
  overpass: { data: OverpassCombinedResult; stale: boolean } | null,
  timedOut = false
): LayerResult<SurfaceWaterValue> {
  const now = new Date().toISOString();
  const dist = resolveDistrictForPoint(place);
  const basinLabel = dist ? dist.river_basin : 'Outside Maharashtra (no Maharashtra basin assigned)';
  const outOfStateWarnings = dist
    ? []
    : [
        `Coordinates (${place.lat}, ${place.lon}) are outside all 36 Maharashtra district polygons; Maharashtra river basin metadata was not assigned.`,
      ];

  if (!overpass) {
    return {
      layer: 'surface_water',
      status: timedOut ? 'timeout' : dist ? 'partial' : 'no_data',
      summary: `${basinLabel} · Overpass timed out`,
      value: dist
        ? {
            summary: `${dist.river_basin} (OSM waterbody query timed out)`,
            counts: { rivers_streams: 0, dams_reservoirs: 0, lakes_wetlands: 0, canals: 0 },
            basin_note: dist.river_basin,
            features: [],
            truncated: false,
          }
        : null,
      provenance: {
        source: 'India-WRIS Basin Registry (OSM Overpass timed out)',
        url: 'https://overpass-api.de/api/interpreter',
        kind: 'cited',
        retrieved_at: now,
        as_of: null,
        license: 'ODbL 1.0',
        confidence: 'low',
      },
      warnings: [
        'OSM Overpass timed out.',
        ...outOfStateWarnings,
      ],
    };
  }
  const { counts, features, truncated } = overpass.data.surface_water;
  const total =
    counts.rivers_streams + counts.dams_reservoirs + counts.lakes_wetlands + counts.canals;
  return {
    layer: 'surface_water',
    status: total > 0 ? 'ok' : 'partial',
    summary:
      total > 0
        ? `${total} water features mapped in ${basinLabel}${truncated ? ' · truncated' : ''}`
        : `${basinLabel} (no mapped water features inside radius)`,
    value: {
      summary:
        total > 0
          ? `${counts.rivers_streams} rivers/streams, ${counts.dams_reservoirs} dams/reservoirs, ${counts.lakes_wetlands} lakes/wetlands, ${counts.canals} canals in ${basinLabel}.`
          : `Located in ${basinLabel}; inspect ISRO Bhuvan waterbody overlay.`,
      counts,
      basin_note: basinLabel,
      features,
      truncated,
    },
    provenance: {
      source: 'OpenStreetMap Overpass + India-WRIS Basin Registry',
      url: overpass.data.mirror_used,
      kind: 'mapped',
      retrieved_at: now,
      as_of: now,
      license: 'ODbL 1.0',
      confidence: !dist ? 'low' : total > 0 ? 'high' : 'medium',
      stale: overpass.stale,
    },
    warnings: [
      ...(overpass.stale ? ['Served stale cached surface water data.'] : []),
      ...(truncated ? ['Overpass surface-water query reached per-category feature cap (truncated).'] : []),
      ...outOfStateWarnings,
    ],
  };
}

export type DataGovQueryFn = typeof queryDataGovIn;

export const AGMARKNET_RESOURCE_ID = '9ef84268-d588-465a-a308-a864a43d0070';

/**
 * Queries data.gov.in Agmarknet daily prices for a Maharashtra district.
 * When a renamed district (Ahilyanagar, Chhatrapati Sambhajinagar, Dharashiv) returns
 * zero records, retries automatically using its legacy name still indexed by Agmarknet.
 */
export async function fetchAgmarknetRecordsForDistrict(
  districtName: string,
  signal?: AbortSignal,
  queryFn: DataGovQueryFn = queryDataGovIn
): Promise<{
  skipped: boolean;
  records: Array<Record<string, unknown>>;
  queriedDistrict: string;
  retriedLegacyName: string | null;
}> {
  const primary = await queryFn(
    AGMARKNET_RESOURCE_ID,
    { state: 'Maharashtra', district: districtName },
    5,
    signal
  );
  if (primary.skipped) {
    return {
      skipped: true,
      records: [],
      queriedDistrict: districtName,
      retriedLegacyName: null,
    };
  }
  if (primary.records.length > 0) {
    return {
      skipped: false,
      records: primary.records,
      queriedDistrict: districtName,
      retriedLegacyName: null,
    };
  }

  const legacyName = LEGACY_DISTRICT_NAMES[districtName];
  if (legacyName) {
    const fallback = await queryFn(
      AGMARKNET_RESOURCE_ID,
      { state: 'Maharashtra', district: legacyName },
      5,
      signal
    );
    return {
      skipped: fallback.skipped,
      records: fallback.records,
      queriedDistrict: legacyName,
      retriedLegacyName: legacyName,
    };
  }

  return {
    skipped: false,
    records: [],
    queriedDistrict: districtName,
    retriedLegacyName: null,
  };
}

export async function buildCropsLayer(
  place: PlaceCandidate,
  annualMm: number,
  monsoonPct: number,
  elevationM: number,
  signal?: AbortSignal,
  options?: {
    hasIrrigationEvidence?: boolean;
    queryFn?: DataGovQueryFn;
  }
): Promise<LayerResult<CropsValue>> {
  const now = new Date().toISOString();
  const dist = resolveDistrictForPoint(place);
  if (!dist) {
    return {
      layer: 'crops',
      status: 'no_data',
      summary: 'Coordinates fall outside Maharashtra — no Maharashtra agro-climatic zone assigned',
      value: null,
      provenance: {
        source: 'Agro-Climatic Rule Inference (NASA POWER + Soil)',
        url: 'https://data.gov.in/',
        kind: 'inferred',
        retrieved_at: now,
        as_of: null,
        license: 'GODL / Derived Open Rules',
        confidence: 'low',
      },
      warnings: [
        `Coordinates (${place.lat}, ${place.lon}) are outside all 36 Maharashtra district polygons; district-keyed crop suitability and Agmarknet mandi lookups were skipped.`,
      ],
    };
  }

  const irrigationEvidence =
    options?.hasIrrigationEvidence ?? hasNearbyIrrigationEvidence(place.lat, place.lon);
  const inferred = inferCropSuitability(
    annualMm,
    monsoonPct,
    elevationM,
    dist.division,
    dist.agro_zone,
    irrigationEvidence
  );
  const warnings: string[] = [];
  let mandiStatus: 'fetched' | 'skipped_no_key' = 'skipped_no_key';
  const mandiRecords: CropsValue['mandi_records'] = [];

  try {
    const govRes = await fetchAgmarknetRecordsForDistrict(
      dist.name,
      signal,
      options?.queryFn ?? queryDataGovIn
    );
    if (govRes.skipped) {
      warnings.push(
        'Live Agmarknet mandi prices skipped: DATA_GOV_IN_API_KEY not set. Crop suitability is inferred.'
      );
    } else {
      mandiStatus = 'fetched';
      if (govRes.retriedLegacyName && govRes.records.length > 0) {
        warnings.push(
          `Agmarknet returned 0 rows for "${dist.name}"; matched legacy district name "${govRes.retriedLegacyName}".`
        );
      }
      for (const r of govRes.records) {
        const minP = Number(r.min_price ?? r.Min_Price);
        const maxP = Number(r.max_price ?? r.Max_Price);
        const modal = Number(r.modal_price ?? r.Modal_Price ?? 0);
        mandiRecords.push({
          market: String(r.market ?? r.Market ?? govRes.queriedDistrict),
          commodity: String(r.commodity ?? r.Commodity ?? 'Commodity'),
          min_price_inr_qtl: Number.isFinite(minP) && minP > 0 ? minP : null,
          max_price_inr_qtl: Number.isFinite(maxP) && maxP > 0 ? maxP : null,
          modal_price_inr_qtl: Number.isFinite(modal) ? modal : 0,
          arrival_date: String(r.arrival_date ?? r.Arrival_Date ?? ''),
        });
      }
      warnings.push('Crop suitability is inferred from rainfall, elevation, irrigation proximity, and agro-climatic zone.');
    }
  } catch (err) {
    warnings.push(
      `Agmarknet query failed (${err instanceof Error ? err.message : 'network error'}); returning inferred suitability.`
    );
  }

  return {
    layer: 'crops',
    status: mandiStatus === 'fetched' ? 'ok' : 'partial',
    summary: `Inferred ${inferred.dominant_crops.slice(0, 3).join(', ')} (${dist.agro_zone})`,
    value: {
      ...inferred,
      mandi_status: mandiStatus,
      mandi_records: mandiRecords,
    },
    provenance: {
      source:
        mandiStatus === 'fetched'
          ? 'data.gov.in Agmarknet + Agro-Climatic Rule Inference'
          : 'Agro-Climatic Rule Inference (NASA POWER + Soil)',
      url: 'https://data.gov.in/',
      kind: 'inferred',
      retrieved_at: now,
      as_of: mandiStatus === 'fetched' ? now : null,
      license: 'GODL / Derived Open Rules',
      confidence: 'medium',
    },
    warnings,
  };
}

export const DEFAULT_PROFILE_DEADLINE_MS = 25_000;

export interface BuildAreaProfileOptions {
  deadlineMs?: number;
  signal?: AbortSignal;
}

function buildSettledErrorLayer<T>(
  layer: LayerResult<T>['layer'],
  reason: unknown,
  deadlineAborted: boolean
): LayerResult<T> {
  const now = new Date().toISOString();
  const timedOut = deadlineAborted || isAbortOrTimeoutError(reason);
  const message = reason instanceof Error ? reason.message : String(reason ?? 'Upstream layer failed');
  return {
    layer,
    status: timedOut ? 'timeout' : 'error',
    summary: timedOut ? `${layer} timed out before completion` : `${layer} unavailable`,
    value: null,
    provenance: {
      source: 'Maharashtra Geo-Intelligence MCP',
      url: '',
      kind: 'inferred',
      retrieved_at: now,
      as_of: null,
      license: 'N/A',
      confidence: 'low',
    },
    warnings: [message],
  };
}

export async function buildAreaProfile(
  placeOrCoords: string,
  radiusKm = 2,
  detail = false,
  options?: BuildAreaProfileOptions
): Promise<AreaProfile> {
  const started = Date.now();
  const clampedRadius = Math.max(0.5, Math.min(radiusKm, 15));
  const deadlineMs = Math.max(50, options?.deadlineMs ?? DEFAULT_PROFILE_DEADLINE_MS);
  const deadlineController = new AbortController();
  const externalSignal = options?.signal;

  const onExternalAbort = () => {
    deadlineController.abort(externalSignal?.reason ?? new Error('Profile request aborted'));
  };
  if (externalSignal?.aborted) {
    deadlineController.abort(externalSignal.reason ?? new Error('Profile request aborted'));
  } else {
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  }

  const deadlineTimer = setTimeout(() => {
    deadlineController.abort(new Error(`Profile deadline of ${deadlineMs}ms exceeded`));
  }, deadlineMs);

  const signal = deadlineController.signal;

  try {
    const { place } = await resolvePlace(placeOrCoords, clampedRadius, signal);
    const resolvedDist = resolveDistrict(place.lat, place.lon);
    const districtSummary = resolvedDist
      ? {
          district_id: resolvedDist.district.id,
          district_name: resolvedDist.district.name,
          division: resolvedDist.district.division,
          resolution_method: resolvedDist.method,
        }
      : null;

    // Run independent upstream calls concurrently with shared deadline signal
    const [terrainSettled, aqiSettled, wxSettled, nasaSettled, overpassSettled] =
      await Promise.allSettled([
        buildTerrainLayer(place, signal),
        buildAqiLayer(place, signal),
        fetchOpenMeteoWeather(place.lat, place.lon, signal),
        fetchNasaPowerClimatology(place.lat, place.lon, signal),
        fetchOverpassCombined(place.lat, place.lon, clampedRadius, signal),
      ]);

    const terrain =
      terrainSettled.status === 'fulfilled'
        ? terrainSettled.value
        : buildSettledErrorLayer<TerrainValue>('terrain', terrainSettled.reason, signal.aborted);
    const aqi =
      aqiSettled.status === 'fulfilled'
        ? aqiSettled.value
        : buildSettledErrorLayer<AqiValue>('aqi', aqiSettled.reason, signal.aborted);

    const wx = wxSettled.status === 'fulfilled' ? wxSettled.value : null;
    const wxTimedOut =
      wxSettled.status === 'rejected' && (signal.aborted || isAbortOrTimeoutError(wxSettled.reason));

    const nasa = nasaSettled.status === 'fulfilled' ? nasaSettled.value : null;
    const nasaTimedOut =
      nasaSettled.status === 'rejected' &&
      (signal.aborted || isAbortOrTimeoutError(nasaSettled.reason));

    const overpass = overpassSettled.status === 'fulfilled' ? overpassSettled.value : null;
    const overpassTimedOut =
      overpassSettled.status === 'rejected' &&
      (signal.aborted || isAbortOrTimeoutError(overpassSettled.reason));

    const wind = buildWindLayer(wx, nasa, wxTimedOut && nasaTimedOut);
    const rainfall = buildRainfallLayer(nasa, nasaTimedOut, resolvedDist?.district.id ?? null);
    const groundwater = buildGroundwaterLayer(place);
    const minerals = buildMineralsLayer(place);
    const infra = buildInfraLayer(overpass, overpassTimedOut);
    const forest = buildForestLayer(overpass, overpassTimedOut);
    const surfaceWater = buildSurfaceWaterLayer(place, overpass, overpassTimedOut);

    const irrigationEvidence = hasNearbyIrrigationEvidence(
      place.lat,
      place.lon,
      surfaceWater.value?.features ?? []
    );

    const [soilSettled, cropsSettled] = await Promise.allSettled([
      buildSoilLayer(place, wx, 'soilgrids_open_meteo', signal),
      buildCropsLayer(
        place,
        rainfall.value?.annual_mm ?? 1100,
        rainfall.value?.monsoon_pct ?? 85,
        terrain.value?.elevation_m ?? 400,
        signal,
        { hasIrrigationEvidence: irrigationEvidence }
      ),
    ]);

    const soil =
      soilSettled.status === 'fulfilled'
        ? soilSettled.value
        : buildSettledErrorLayer<SoilValue>('soil', soilSettled.reason, signal.aborted);
    const crops =
      cropsSettled.status === 'fulfilled'
        ? cropsSettled.value
        : buildSettledErrorLayer<CropsValue>('crops', cropsSettled.reason, signal.aborted);

    // Only located OSM/mapped vector features emit map markers; district-level layers
    // (groundwater, minerals, crops, soil-district) never emit markers at invented offsets.
    const markers: MapMarker[] = [];
    const markerCap = detail ? 40 : 25;

    for (const f of (infra.value?.features ?? []).slice(0, markerCap)) {
      markers.push({
        layer: 'infra',
        name: f.name,
        category: f.category,
        lat: f.lat,
        lon: f.lon,
        osm_id: f.osm_id,
        unnamed: f.unnamed,
        geometry: f.geometry,
      });
    }
    for (const f of (forest.value?.features ?? []).slice(0, markerCap)) {
      markers.push({
        layer: 'forest',
        name: f.name,
        category: f.category,
        lat: f.lat,
        lon: f.lon,
        osm_id: f.osm_id,
        unnamed: f.unnamed,
        geometry: f.geometry,
      });
    }
    for (const f of (surfaceWater.value?.features ?? []).slice(0, markerCap)) {
      markers.push({
        layer: 'surface_water',
        name: f.name,
        category: f.category,
        lat: f.lat,
        lon: f.lon,
        osm_id: f.osm_id,
        unnamed: f.unnamed,
        geometry: f.geometry,
      });
    }

    return {
      place,
      district_summary: districtSummary,
      radius_km: clampedRadius,
      generated_at: new Date().toISOString(),
      duration_ms: Date.now() - started,
      terrain,
      layers: {
        aqi,
        wind,
        rainfall,
        groundwater,
        minerals,
        infra,
        forest,
        soil,
        surface_water: surfaceWater,
        crops,
      },
      markers,
      privacy_notice: PRIVACY_NOTICE,
    };
  } finally {
    clearTimeout(deadlineTimer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}
