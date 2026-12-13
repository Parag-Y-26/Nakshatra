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
import { MH_MINERALS_36 } from './data/mhMinerals';
import { MH_SOIL_BY_DISTRICT } from './data/mhSoilByDistrict';
import {
  buildFivePointStencil,
  computeSlopeAndAspect,
  resolveDistrictByPoint,
} from './geo';
import { PRIVACY_NOTICE } from './presets';

function resolveDistrictForPoint(place: PlaceCandidate): DistrictRecord | null {
  return resolveDistrictByPoint(place.lat, place.lon)?.district ?? null;
}

export function classifyEaqiLabel(eaqi: number | null): string {
  if (eaqi === null) return 'Unknown';
  if (eaqi <= 20) return 'Good';
  if (eaqi <= 40) return 'Fair';
  if (eaqi <= 80) return 'Moderate';
  if (eaqi <= 100) return 'Poor';
  return 'Very poor';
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
  agroZone: string
): Omit<CropsValue, 'mandi_status' | 'mandi_records'> {
  if (division === 'Konkan' || annualMm >= 1800) {
    return {
      dominant_crops: ['Alphonso Mango & Horticulture', 'Cashew', 'Coconut', 'Kharif Paddy'],
      kharif_suitable: ['Paddy (Rice)', 'Finger Millet (Nachni)', 'Kokum'],
      rabi_suitable: ['Horse Gram (Kulith)', 'Cowpea (Chavli)', 'Irrigated Vegetables'],
      season_summary: `High-rainfall coastal/ghat horticulture & paddy system (${monsoonPct}% Jun–Sep monsoon share)`,
      agro_climatic_zone: agroZone,
    };
  }
  if (annualMm >= 1200 || elevationM >= 550) {
    return {
      dominant_crops: ['Paddy (Rice)', 'Sugarcane', 'Soybean', 'Vegetables'],
      kharif_suitable: ['Paddy (Rice)', 'Soybean', 'Maize', 'Finger Millet'],
      rabi_suitable: ['Wheat', 'Gram (Harbhara)', 'Onion & Vegetables'],
      season_summary: `Sub-montane / high-rainfall Kharif paddy-soybean system (${monsoonPct}% monsoon share)`,
      agro_climatic_zone: agroZone,
    };
  }
  if (division === 'Nagpur' || division === 'Amravati') {
    return {
      dominant_crops: ['Cotton', 'Soybean', 'Tur (Pigeon Pea)', 'Paddy (East Vidarbha)'],
      kharif_suitable: ['Cotton', 'Soybean', 'Tur', 'Jowar'],
      rabi_suitable: ['Gram (Chana)', 'Wheat', 'Linseed'],
      season_summary: `Vidarbha black-soil cotton/soybean & pulse system (${monsoonPct}% monsoon share)`,
      agro_climatic_zone: agroZone,
    };
  }
  return {
    dominant_crops: ['Jowar (Sorghum)', 'Bajra', 'Soybean', 'Tur & Gram'],
    kharif_suitable: ['Soybean', 'Bajra', 'Tur (Pigeon Pea)', 'Cotton'],
    rabi_suitable: ['Rabi Jowar', 'Gram (Harbhara)', 'Safflower', 'Onion'],
    season_summary: `Deccan plateau semi-arid Kharif/Rabi dryland & irrigated system (${monsoonPct}% monsoon share)`,
    agro_climatic_zone: agroZone,
  };
}

export async function resolvePlace(
  placeOrCoords: string,
  radiusKm = 2
): Promise<{ place: PlaceCandidate; candidates: PlaceCandidate[]; warnings: string[] }> {
  const res = await geocodeMaharashtra(placeOrCoords, radiusKm);
  if (res.candidates.length === 0) {
    throw new Error(
      `No Maharashtra location found for "${placeOrCoords}". Try a district, town, 6-digit PIN, or lat,lon.`
    );
  }
  return { place: res.candidates[0], candidates: res.candidates, warnings: res.warnings };
}

export async function buildTerrainLayer(place: PlaceCandidate): Promise<LayerResult<TerrainValue>> {
  const now = new Date().toISOString();
  const stencilCoords = buildFivePointStencil(place.lat, place.lon, 500);
  try {
    const { elevations, stale } = await fetchOpenMeteoElevations(stencilCoords);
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
    return {
      layer: 'terrain',
      status: 'error',
      summary: 'Elevation service unavailable',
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

export async function buildAqiLayer(place: PlaceCandidate): Promise<LayerResult<AqiValue>> {
  const now = new Date().toISOString();
  try {
    const { data, stale } = await fetchOpenMeteoAqi(place.lat, place.lon);
    const label = classifyEaqiLabel(data.european_aqi);
    const warnings = ['No CPCB station verified within 25 km; value is CAMS modeled, not measured.'];
    if (stale) warnings.push('Served stale cached AQI value.');
    return {
      layer: 'aqi',
      status: 'ok',
      summary: `EAQI ${data.european_aqi ?? 'N/A'} (${label}) · PM2.5 ${data.pm2_5 ?? 'N/A'} µg/m³, modeled`,
      value: {
        eaqi: data.european_aqi,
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
    return {
      layer: 'aqi',
      status: 'error',
      summary: 'AQI feed unavailable',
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
  nasa: { data: RawNasaPower; stale: boolean } | null
): LayerResult<WindValue> {
  const now = new Date().toISOString();
  if (!wx && !nasa) {
    return {
      layer: 'wind',
      status: 'error',
      summary: 'Wind providers unavailable',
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
      warnings: ['Both Open-Meteo and NASA POWER failed for wind'],
    };
  }
  const s10 = wx?.data.wind_speed_10m ?? null;
  const g10 = wx?.data.wind_gusts_10m ?? null;
  const dir = wx?.data.wind_direction_10m ?? null;
  const s80 = wx?.data.wind_speed_80m ?? null;
  const ann = nasa?.data.wind_ann_ms ?? null;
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
            ann !== null ? `, 30-yr mean ${ann} m/s` : ''
          }`
        : `30-yr mean 2m wind ${ann ?? 'N/A'} m/s`,
    value: {
      speed_10m_kmh: s10,
      gusts_10m_kmh: g10,
      direction_deg: dir,
      speed_80m_kmh: s80,
      climatology_ann_ms: ann,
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
  nasa: { data: RawNasaPower; stale: boolean } | null
): LayerResult<RainfallValue> {
  const now = new Date().toISOString();
  if (!nasa) {
    return {
      layer: 'rainfall',
      status: 'error',
      summary: 'NASA POWER rainfall climatology unavailable',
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
  const warnings: string[] = [];
  if (nasa.stale) warnings.push('Served stale cached NASA POWER climatology.');
  if (process.env.IMD_ENABLED !== 'true') {
    warnings.push('IMD live district warnings skipped (IMD_ENABLED=false; requires whitelisted IP).');
  }
  return {
    layer: 'rainfall',
    status: 'ok',
    summary: `${d.annual_mm} mm/yr normal · ${d.monsoon_pct}% Jun–Sep monsoon share`,
    value: {
      annual_mm: d.annual_mm,
      monsoon_mm: d.monsoon_mm,
      monsoon_pct: d.monsoon_pct,
      monthly_mm: d.monthly_mm,
      mean_temp_c: d.mean_temp_c,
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
    summary: `${dist.aquifer} · GSDA live station telemetry unavailable from current network`,
    value: {
      agency: 'GSDA Maharashtra (NWDP Telemetry) / CGWB',
      aquifer: dist.aquifer,
      nearest_station: null,
      distance_km: null,
      water_level_mbgl: null,
      telemetry_available: false,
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
      'NWDP / India-WRIS station telemetry requires Indian IP reachability; regional aquifer metadata returned without fabricating well depth.',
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
  overpass: { data: OverpassCombinedResult; stale: boolean } | null
): LayerResult<InfraValue> {
  const now = new Date().toISOString();
  if (!overpass) {
    return {
      layer: 'infra',
      status: 'no_data',
      summary: 'Overpass timed out; inspect ISRO Bhuvan 1:50K built-up WMS overlay',
      value: {
        summary: 'Public infrastructure features unavailable from Overpass timeout; check Bhuvan WMS overlay.',
        counts: { highways: 0, railways: 0, hospitals: 0, substations: 0, industrial: 0 },
        bhuvan_class: 'Inspect ISRO Bhuvan 1:50K WMS',
        features: [],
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
  const { counts, features } = overpass.data.infra;
  const total =
    counts.highways + counts.railways + counts.hospitals + counts.substations + counts.industrial;
  const topNames = features
    .slice(0, 3)
    .map((f) => f.name)
    .join(', ');
  return {
    layer: 'infra',
    status: total > 0 ? 'ok' : 'no_data',
    summary:
      total > 0
        ? `${total} public features mapped (${topNames || 'highways/rail/civic'})`
        : 'No major highways, rail, hospitals, or MIDC nodes mapped in search radius',
    value: {
      summary:
        total > 0
          ? `${counts.highways} highway segments, ${counts.railways} rail nodes, ${counts.hospitals} hospitals, ${counts.substations} substations, ${counts.industrial} industrial zones`
          : 'No mapped major public infrastructure inside radius; inspect ISRO Bhuvan WMS.',
      counts,
      bhuvan_class: 'ISRO Bhuvan 1:50K LULC Built-up Overlay',
      features,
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
    warnings: overpass.stale ? ['Served stale cached Overpass infrastructure result.'] : [],
  };
}

export function buildForestLayer(
  overpass: { data: OverpassCombinedResult; stale: boolean } | null
): LayerResult<ForestValue> {
  const now = new Date().toISOString();
  const protectedCount = overpass?.data.forest.protected_count ?? 0;
  const woodedCount = overpass?.data.forest.wooded_count ?? 0;
  const features = overpass?.data.forest.features ?? [];
  const total = protectedCount + woodedCount;

  return {
    layer: 'forest',
    status: overpass ? (total > 0 ? 'ok' : 'partial') : 'partial',
    summary:
      total > 0
        ? `${protectedCount} protected areas, ${woodedCount} wooded/forest polygons + ISRO Bhuvan WMS`
        : 'No OSM forest polygons in radius; inspect ISRO Bhuvan 1:50K LULC WMS overlay',
    value: {
      summary:
        total > 0
          ? `${protectedCount} protected/reserve features and ${woodedCount} mapped wooded polygons nearby.`
          : 'Inspect live ISRO Bhuvan 1:50K forest cover WMS layer (lulc:MH_LULC50K_1516).',
      protected_count: protectedCount,
      wooded_count: woodedCount,
      bhuvan_layer: 'lulc:MH_LULC50K_1516',
      wms_url: 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/lulc/wms',
      features,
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
    warnings: !overpass
      ? ['OSM Overpass timed out; ISRO Bhuvan WMS overlay remains available on map.']
      : [],
  };
}

export async function buildSoilLayer(
  place: PlaceCandidate,
  wx: { data: RawOpenMeteoWeather; stale: boolean } | null,
  providerMode: 'soilgrids_open_meteo' | 'nbss_district' = 'soilgrids_open_meteo'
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
    const sg = await fetchSoilGrids(place.lat, place.lon);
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
  overpass: { data: OverpassCombinedResult; stale: boolean } | null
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
      status: dist ? 'partial' : 'no_data',
      summary: `${basinLabel} · Overpass timed out`,
      value: dist
        ? {
            summary: `${dist.river_basin} (OSM waterbody query timed out)`,
            counts: { rivers_streams: 0, dams_reservoirs: 0, lakes_wetlands: 0, canals: 0 },
            basin_note: dist.river_basin,
            features: [],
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
  const { counts, features } = overpass.data.surface_water;
  const total =
    counts.rivers_streams + counts.dams_reservoirs + counts.lakes_wetlands + counts.canals;
  return {
    layer: 'surface_water',
    status: total > 0 ? 'ok' : 'partial',
    summary:
      total > 0
        ? `${total} water features mapped in ${basinLabel}`
        : `${basinLabel} (no named water features inside radius)`,
    value: {
      summary:
        total > 0
          ? `${counts.rivers_streams} rivers/streams, ${counts.dams_reservoirs} dams/reservoirs, ${counts.lakes_wetlands} lakes/wetlands, ${counts.canals} canals in ${basinLabel}.`
          : `Located in ${basinLabel}; inspect ISRO Bhuvan waterbody overlay.`,
      counts,
      basin_note: basinLabel,
      features,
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
      ...outOfStateWarnings,
    ],
  };
}

export async function buildCropsLayer(
  place: PlaceCandidate,
  annualMm: number,
  monsoonPct: number,
  elevationM: number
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

  const inferred = inferCropSuitability(
    annualMm,
    monsoonPct,
    elevationM,
    dist.division,
    dist.agro_zone
  );
  const warnings: string[] = [];
  let mandiStatus: 'fetched' | 'skipped_no_key' = 'skipped_no_key';
  const mandiRecords: CropsValue['mandi_records'] = [];

  // Optional Agmarknet daily prices resource on data.gov.in
  const AGMARKNET_RESOURCE = '9ef84268-d588-465a-a308-a864a43d0070';
  try {
    const govRes = await queryDataGovIn(
      AGMARKNET_RESOURCE,
      { state: 'Maharashtra', district: dist.name },
      5
    );
    if (govRes.skipped) {
      warnings.push(
        'Live Agmarknet mandi prices skipped: DATA_GOV_IN_API_KEY not set. Crop suitability is inferred.'
      );
    } else {
      mandiStatus = 'fetched';
      for (const r of govRes.records) {
        const modal = Number(r.modal_price ?? r.Modal_Price ?? 0);
        mandiRecords.push({
          market: String(r.market ?? r.Market ?? dist.name),
          commodity: String(r.commodity ?? r.Commodity ?? 'Commodity'),
          modal_price_inr_qtl: Number.isFinite(modal) ? modal : 0,
          arrival_date: String(r.arrival_date ?? r.Arrival_Date ?? ''),
        });
      }
      warnings.push('Crop suitability is inferred from rainfall, elevation, and agro-climatic zone.');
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

export async function buildAreaProfile(
  placeOrCoords: string,
  radiusKm = 2,
  detail = false
): Promise<AreaProfile> {
  const started = Date.now();
  const clampedRadius = Math.max(0.5, Math.min(radiusKm, 15));
  const { place } = await resolvePlace(placeOrCoords, clampedRadius);
  const resolvedDist = resolveDistrictByPoint(place.lat, place.lon);
  const districtSummary = resolvedDist
    ? {
        district_id: resolvedDist.district.id,
        district_name: resolvedDist.district.name,
        division: resolvedDist.district.division,
        resolution_method: resolvedDist.method,
      }
    : null;

  // Run independent upstream calls concurrently with return-settled resilience
  const [terrainSettled, aqiSettled, wxSettled, nasaSettled, overpassSettled] =
    await Promise.allSettled([
      buildTerrainLayer(place),
      buildAqiLayer(place),
      fetchOpenMeteoWeather(place.lat, place.lon),
      fetchNasaPowerClimatology(place.lat, place.lon),
      fetchOverpassCombined(place.lat, place.lon, clampedRadius),
    ]);

  const terrain =
    terrainSettled.status === 'fulfilled'
      ? terrainSettled.value
      : await buildTerrainLayer(place);
  const aqi =
    aqiSettled.status === 'fulfilled' ? aqiSettled.value : await buildAqiLayer(place);
  const wx = wxSettled.status === 'fulfilled' ? wxSettled.value : null;
  const nasa = nasaSettled.status === 'fulfilled' ? nasaSettled.value : null;
  const overpass = overpassSettled.status === 'fulfilled' ? overpassSettled.value : null;

  const wind = buildWindLayer(wx, nasa);
  const rainfall = buildRainfallLayer(nasa);
  const groundwater = buildGroundwaterLayer(place);
  const minerals = buildMineralsLayer(place);
  const infra = buildInfraLayer(overpass);
  const forest = buildForestLayer(overpass);
  const surfaceWater = buildSurfaceWaterLayer(place, overpass);

  const [soil, crops] = await Promise.all([
    buildSoilLayer(place, wx),
    buildCropsLayer(
      place,
      rainfall.value?.annual_mm ?? 1100,
      rainfall.value?.monsoon_pct ?? 85,
      terrain.value?.elevation_m ?? 400
    ),
  ]);

  // Only located OSM/mapped vector features emit map markers; district-level layers
  // (groundwater, minerals, crops, soil-district) never emit markers at invented offsets.
  const markers: MapMarker[] = [];
  const featureCap = detail ? 12 : 5;

  for (const f of (infra.value?.features ?? []).slice(0, featureCap)) {
    markers.push({ layer: 'infra', name: f.name, category: f.category, lat: f.lat, lon: f.lon });
  }
  for (const f of (forest.value?.features ?? []).slice(0, featureCap)) {
    markers.push({ layer: 'forest', name: f.name, category: f.category, lat: f.lat, lon: f.lon });
  }
  for (const f of (surfaceWater.value?.features ?? []).slice(0, featureCap)) {
    markers.push({
      layer: 'surface_water',
      name: f.name,
      category: f.category,
      lat: f.lat,
      lon: f.lon,
    });
  }

  if (!detail) {
    // Compact mode trims long feature arrays inside individual layers for LLM context budget
    if (infra.value) infra.value.features = infra.value.features.slice(0, 4);
    if (forest.value) forest.value.features = forest.value.features.slice(0, 4);
    if (surfaceWater.value) surfaceWater.value.features = surfaceWater.value.features.slice(0, 4);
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
}
