import assert from 'node:assert/strict';
import test from 'node:test';
import type { LiveSpatialGrid } from '../types/geo.ts';
import { isPointInMaharashtra } from './data/mhGeoAtlas.ts';
import { EXAMPLE_SNAPSHOTS } from './presets.ts';
import {
  AQI_COLOR_STOPS,
  DISTRICT_AQUIFER_SCORE,
  DISTRICT_SOIL_INDEX,
  SpatialGridFetchGuard,
  bilinearSampleLiveGrid,
  extractMarchingSquaresSegments,
  getLayerLegendScale,
  interpolateColorRamp,
  latToMercatorY,
  mercatorYToLat,
  normalizeEaqi,
  sampleAqiField,
  sampleLivePrecipMmPerHr,
  sampleRainfallField,
  sampleRealTerrestrialField,
  sampleRegionalScalarField,
  sampleSoilMoistureField,
  sampleWindVector,
} from './spatialFields.ts';
import { sampleDrapeColor } from './terrain3d.ts';

test('interpolateColorRamp clamps bounds and aligns AQI stops to EEA breakpoints [0..120]', () => {
  const low = interpolateColorRamp(AQI_COLOR_STOPS, -0.5);
  const high = interpolateColorRamp(AQI_COLOR_STOPS, 1.5);
  const modStop = interpolateColorRamp(AQI_COLOR_STOPS, normalizeEaqi(60));
  assert.deepEqual(low, [22, 163, 74]);
  assert.deepEqual(high, [147, 51, 234]);
  assert.deepEqual(modStop, [250, 204, 21]);
});

test('Web Mercator latitude projection roundtrips accurately for Maharashtra latitudes', () => {
  for (const lat of [15.6, 18.7572, 19.9975, 21.1458]) {
    const roundtrip = mercatorYToLat(latToMercatorY(lat));
    assert.ok(Math.abs(roundtrip - lat) < 1e-10, `roundtrip drift for ${lat}: ${roundtrip}`);
  }
});

test('isPointInMaharashtra strictly excludes Arabian Sea and includes real Maharashtra cities', () => {
  // Arabian Sea points west of Mumbai / Alibag / Ratnagiri
  assert.equal(isPointInMaharashtra(18.6, 72.3), false);
  assert.equal(isPointInMaharashtra(19.0, 72.0), false);
  assert.equal(isPointInMaharashtra(17.2, 72.5), false);
  // Real Maharashtra cities
  assert.equal(isPointInMaharashtra(18.52, 73.85), true); // Pune
  assert.equal(isPointInMaharashtra(19.07, 72.88), true); // Mumbai
  assert.equal(isPointInMaharashtra(19.96, 79.30), true); // Chandrapur
  assert.equal(isPointInMaharashtra(21.14, 79.09), true); // Nagpur
  assert.equal(isPointInMaharashtra(16.99, 73.31), true); // Ratnagiri
});

test('terrestrial overlays return null over Arabian Sea (zero ocean bleed) and real mineral belts on land', () => {
  const profile = EXAMPLE_SNAPSHOTS.waksai;

  // Arabian Sea must be completely masked out
  for (const layer of ['minerals', 'groundwater', 'soil', 'crops', 'forest'] as const) {
    assert.equal(
      sampleRealTerrestrialField(layer, 18.6, 72.3, profile),
      null,
      `expected ${layer} to be masked (null) over Arabian Sea`
    );
  }

  // Pune Deccan Trap basalt has no major metallic deposit -> clean low baseline
  const puneMinerals = sampleRealTerrestrialField('minerals', 18.52, 73.85, profile);
  assert.ok(puneMinerals !== null && puneMinerals <= 0.12, `expected low basalt baseline in Pune, got ${puneMinerals}`);

  // Even if a profile contained stray district markers, spatialFields must NOT synthesize fake hotspots from them
  const profileWithStrayMarkers = {
    ...profile,
    markers: [
      { layer: 'minerals' as const, name: 'Fake offset', category: 'minerals', lat: 18.52, lon: 73.85 },
      { layer: 'groundwater' as const, name: 'Fake offset', category: 'aquifer', lat: 18.52, lon: 73.85 },
    ],
  };
  assert.equal(
    sampleRealTerrestrialField('minerals', 18.52, 73.85, profileWithStrayMarkers),
    puneMinerals,
    'minerals marker must not boost mineral field'
  );
  assert.equal(
    sampleRealTerrestrialField('groundwater', 18.52, 73.85, profileWithStrayMarkers),
    sampleRealTerrestrialField('groundwater', 18.52, 73.85, profile),
    'groundwater marker must not boost groundwater field'
  );

  // Real documented deposits must register strongly
  const surjagarh = sampleRealTerrestrialField('minerals', 19.63, 80.32, profile);
  const ballarpur = sampleRealTerrestrialField('minerals', 19.85, 79.35, profile);
  const shrivardhan = sampleRealTerrestrialField('minerals', 18.14, 73.05, profile);
  assert.ok(surjagarh !== null && surjagarh >= 0.85, `Surjagarh iron ore too weak: ${surjagarh}`);
  assert.ok(ballarpur !== null && ballarpur >= 0.85, `Ballarpur coalfield too weak: ${ballarpur}`);
  assert.ok(shrivardhan !== null && shrivardhan >= 0.85, `Shrivardhan bauxite too weak: ${shrivardhan}`);
});

test('bilinearSampleLiveGrid interpolates exact corner and midpoint values on a live grid', () => {
  const mockGrid: LiveSpatialGrid = {
    layer: 'aqi',
    bounds: { south: 18.0, north: 20.0, west: 73.0, east: 75.0 },
    rows: 2,
    cols: 2,
    source: 'Open-Meteo CAMS Air Quality API (live 2×2 spatial grid)',
    retrieved_at: new Date().toISOString(),
    live: true,
    stale: false,
    points: [
      { lat: 20.0, lon: 73.0, eaqi: 40 },
      { lat: 20.0, lon: 75.0, eaqi: 80 },
      { lat: 18.0, lon: 73.0, eaqi: 60 },
      { lat: 18.0, lon: 75.0, eaqi: 100 },
    ],
  };

  assert.equal(bilinearSampleLiveGrid(mockGrid, 20.0, 73.0, (p) => p.eaqi), 40);
  assert.equal(bilinearSampleLiveGrid(mockGrid, 18.0, 75.0, (p) => p.eaqi), 100);
  assert.equal(bilinearSampleLiveGrid(mockGrid, 19.0, 74.0, (p) => p.eaqi), 70);
});

test('all spatial field samplers stay strictly earth-fixed (zoom-invariant) across district/town zooms', () => {
  const profile = EXAMPLE_SNAPSHOTS.waksai;
  const lat = 18.768;
  const lon = 73.441;

  assert.equal(sampleAqiField(lat, lon, profile, 10), sampleAqiField(lat, lon, profile, 14));
  assert.equal(sampleRainfallField(lat, lon, profile, 10), sampleRainfallField(lat, lon, profile, 14));
  assert.deepEqual(
    sampleWindVector(lat, lon, profile, 1.2, 10),
    sampleWindVector(lat, lon, profile, 1.2, 14)
  );
  for (const layer of ['groundwater', 'soil', 'minerals', 'crops', 'forest'] as const) {
    assert.equal(
      sampleRegionalScalarField(layer, lat, lon, profile, 10),
      sampleRegionalScalarField(layer, lat, lon, profile, 14),
      `${layer} field shifted between zoom 10 and zoom 14`
    );
  }
});

test('extractMarchingSquaresSegments skips NaN masked ocean cells cleanly', () => {
  const gw = 4;
  const gh = 4;
  const grid = new Float32Array([
    Number.NaN, 0.2, 0.2, 0.1,
    Number.NaN, 0.9, 0.9, 0.2,
    0.2, 0.9, 0.9, 0.2,
    0.1, 0.2, 0.2, 0.1,
  ]);
  const segs = extractMarchingSquaresSegments(grid, gw, gh, 0.5, 10);
  assert.ok(segs.length >= 6, `expected valid contour segments, got ${segs.length}`);
  for (const s of segs) {
    assert.ok(Number.isFinite(s.x1) && Number.isFinite(s.y1));
    assert.ok(Number.isFinite(s.x2) && Number.isFinite(s.y2));
  }
});

test('sampleRainfallField reflects real Maharashtra Konkan vs Solapur rain-shadow normals', () => {
  const profile = EXAMPLE_SNAPSHOTS.waksai;
  const ratnagiriRain = sampleRainfallField(16.99, 73.31, profile, 10);
  const solapurRain = sampleRainfallField(17.66, 75.91, profile, 10);
  assert.ok(ratnagiriRain > 2600, `expected Konkan rainfall > 2600 mm, got ${ratnagiriRain}`);
  assert.ok(solapurRain < 800, `expected Solapur rain shadow < 800 mm, got ${solapurRain}`);
  assert.ok(ratnagiriRain > solapurRain * 3.5);
});

test('sampleAqiField and sampleWindVector integrate live multi-point grids accurately', () => {
  const profile = EXAMPLE_SNAPSHOTS.ratnagiri;
  const liveWind: LiveSpatialGrid = {
    layer: 'wind',
    bounds: { south: 16.0, north: 18.0, west: 72.5, east: 74.5 },
    rows: 2,
    cols: 2,
    source: 'Open-Meteo ECMWF/GFS (live 2×2 grid)',
    retrieved_at: new Date().toISOString(),
    live: true,
    stale: false,
    points: [
      { lat: 18.0, lon: 72.5, wind_speed_kmh: 22, wind_dir_deg: 280, wind_gusts_kmh: 34 },
      { lat: 18.0, lon: 74.5, wind_speed_kmh: 10, wind_dir_deg: 270, wind_gusts_kmh: 16 },
      { lat: 16.0, lon: 72.5, wind_speed_kmh: 24, wind_dir_deg: 285, wind_gusts_kmh: 36 },
      { lat: 16.0, lon: 74.5, wind_speed_kmh: 12, wind_dir_deg: 275, wind_gusts_kmh: 18 },
    ],
  };

  const coastal = sampleWindVector(17.0, 72.6, profile, 0, 10, liveWind);
  const inland = sampleWindVector(17.0, 74.4, profile, 0, 10, liveWind);
  assert.ok(coastal.speedKmh > inland.speedKmh + 8, `expected stronger coastal wind (${coastal.speedKmh}) vs inland (${inland.speedKmh})`);

  const scale = getLayerLegendScale('wind', profile, liveWind);
  assert.ok(scale.dataSource.includes('Open-Meteo'));
});

test('sampleRainfallField keeps annual mm/yr separate from instantaneous live precip_mm_per_hr', () => {
  const profile = EXAMPLE_SNAPSHOTS.waksai;
  const liveRain: LiveSpatialGrid = {
    layer: 'rainfall',
    bounds: { south: 18.0, north: 19.5, west: 73.0, east: 74.5 },
    rows: 2,
    cols: 2,
    source: 'Open-Meteo Live Precipitation',
    retrieved_at: new Date().toISOString(),
    live: true,
    stale: false,
    points: [
      { lat: 19.5, lon: 73.0, precip_mm_per_hr: 10 },
      { lat: 19.5, lon: 74.5, precip_mm_per_hr: 10 },
      { lat: 18.0, lon: 73.0, precip_mm_per_hr: 10 },
      { lat: 18.0, lon: 74.5, precip_mm_per_hr: 10 },
    ],
  };

  const withoutLive = sampleRainfallField(18.75, 73.45, profile, 12, null);
  const withLive = sampleRainfallField(18.75, 73.45, profile, 12, liveRain);
  assert.equal(withLive, withoutLive, 'Instantaneous mm/hr must not be added into annual mm/yr');
  assert.equal(sampleLivePrecipMmPerHr(18.75, 73.45, liveRain), 10);
});

test('2D overlay AQI ramp and 3D terrain drape AQI colors match across EEA breakpoints', () => {
  const baseProfile = EXAMPLE_SNAPSHOTS.waksai;
  const lat = baseProfile.place.lat;
  const lon = baseProfile.place.lon;

  for (const eaqi of [15, 20, 40, 60, 80, 100, 120]) {
    const profileWithEaqi = {
      ...baseProfile,
      layers: {
        ...baseProfile.layers,
        aqi: {
          ...baseProfile.layers.aqi,
          value: {
            ...(baseProfile.layers.aqi.value ?? {
              eaqi: null,
              pm2_5: null,
              pm10: null,
              no2: null,
              o3: null,
              status_label: 'Unknown',
              cpcb_station_note: '',
            }),
            eaqi,
          },
        },
      },
    };
    const sampledEaqi = sampleAqiField(lat, lon, profileWithEaqi, 12);
    const rgb2d = interpolateColorRamp(AQI_COLOR_STOPS, normalizeEaqi(sampledEaqi));
    const rgb3d = sampleDrapeColor('aqi', lat, lon, 0.5, profileWithEaqi);
    assert.deepEqual(rgb3d, rgb2d, `2D/3D AQI color mismatch at EAQI=${eaqi}`);
  }
});

test('SpatialGridFetchGuard clears activeKey after failure or abort so retries succeed', async () => {
  const guard = new SpatialGridFetchGuard(4);
  const validGrid: LiveSpatialGrid = {
    layer: 'aqi',
    bounds: { south: 18, north: 19, west: 73, east: 74 },
    rows: 2,
    cols: 2,
    source: 'Open-Meteo CAMS',
    retrieved_at: new Date().toISOString(),
    live: true,
    stale: false,
    points: [
      { lat: 19, lon: 73, eaqi: 30 },
      { lat: 19, lon: 74, eaqi: 35 },
      { lat: 18, lon: 73, eaqi: 40 },
      { lat: 18, lon: 74, eaqi: 45 },
    ],
  };

  // 1) Network rejection resets activeKey
  await guard.request(
    'aqi:18,73,19,74',
    async () => {
      throw new Error('502 Bad Gateway');
    },
    () => {
      assert.fail('Should not call onResult on failed fetch');
    }
  );
  assert.equal(guard.getActiveKey(), '');

  // 2) Aborted fetch (superseded by another key) resets activeKey and allows retrying original key
  let abortedFirst = false;
  const p1 = guard.request(
    'aqi:18,73,19,74',
    (signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          abortedFirst = true;
          reject(new Error('Aborted'));
        });
      }),
    () => {}
  );
  const p2 = guard.request(
    'aqi:19,74,20,75',
    async () => null, // non-OK response
    () => {}
  );
  await Promise.all([p1, p2]);
  assert.equal(abortedFirst, true);
  assert.equal(guard.getActiveKey(), '');

  // 3) Retry of original key now succeeds and populates cache
  let delivered: LiveSpatialGrid | null = null;
  await guard.request(
    'aqi:18,73,19,74',
    async () => validGrid,
    (grid) => {
      delivered = grid;
    }
  );
  assert.equal(delivered, validGrid);
  assert.equal(guard.getActiveKey(), '');
  assert.equal(guard.getCached('aqi:18,73,19,74'), validGrid);
});

test('DISTRICT_AQUIFER_SCORE never assigns 0.86 to saline, scarcity, or coastal districts (only fresh inland alluvial)', () => {
  const disallowed086 = [
    // Purna saline belt
    'amravati',
    'akola',
    'buldhana',
    // Scarcity zone
    'sangli',
    'solapur',
    'nashik',
    'dhule',
    'ahilyanagar',
    'beed',
    'dharashiv',
    // Coastal districts
    'mumbai_city',
    'mumbai_suburban',
    'thane',
    'palghar',
    'raigad',
    'ratnagiri',
    'sindhudurg',
  ];
  for (const id of disallowed086) {
    assert.ok(id in DISTRICT_AQUIFER_SCORE, `Missing DISTRICT_AQUIFER_SCORE for ${id}`);
    assert.ok(
      DISTRICT_AQUIFER_SCORE[id] < 0.86,
      `District ${id} must not score 0.86 (got ${DISTRICT_AQUIFER_SCORE[id]})`
    );
  }
  assert.equal(DISTRICT_AQUIFER_SCORE.jalgaon, 0.86);
  assert.equal(DISTRICT_AQUIFER_SCORE.nandurbar, 0.86);
});

test('DISTRICT_SOIL_INDEX maps eastern red-yellow districts accurately and keeps soil taxonomy invariant to live moisture', () => {
  assert.equal(DISTRICT_SOIL_INDEX.bhandara, 0.34);
  assert.equal(DISTRICT_SOIL_INDEX.gondia, 0.34);
  assert.equal(DISTRICT_SOIL_INDEX.gadchiroli, 0.34);

  const profile = EXAMPLE_SNAPSHOTS.waksai;
  const makeSoilGrid = (moist: number): LiveSpatialGrid => ({
    layer: 'soil',
    bounds: { south: 18.0, north: 19.5, west: 73.0, east: 74.5 },
    rows: 2,
    cols: 2,
    source: 'Open-Meteo 0–1 cm Soil Moisture',
    retrieved_at: new Date().toISOString(),
    live: true,
    stale: false,
    points: [
      { lat: 19.5, lon: 73.0, soil_moisture: moist },
      { lat: 19.5, lon: 74.5, soil_moisture: moist },
      { lat: 18.0, lon: 73.0, soil_moisture: moist },
      { lat: 18.0, lon: 74.5, soil_moisture: moist },
    ],
  });

  const taxDry = sampleRealTerrestrialField('soil', 18.75, 73.45, profile, makeSoilGrid(0.05));
  const taxWet = sampleRealTerrestrialField('soil', 18.75, 73.45, profile, makeSoilGrid(0.45));
  assert.equal(taxDry, taxWet, 'Soil taxonomy field must be invariant to live soil moisture');

  const mDry = sampleSoilMoistureField(18.75, 73.45, profile, makeSoilGrid(0.05));
  const mWet = sampleSoilMoistureField(18.75, 73.45, profile, makeSoilGrid(0.45));
  assert.ok(mDry !== null && Math.abs(mDry - 0.05) < 1e-6);
  assert.ok(mWet !== null && Math.abs(mWet - 0.45) < 1e-6);
  assert.equal(sampleSoilMoistureField(18.6, 72.3, profile, makeSoilGrid(0.3)), null);
});

test('sampleWindVector is time-invariant (no sinusoidal gusts) and sampleAqiField has no fabricated marker plumes', () => {
  const profile = EXAMPLE_SNAPSHOTS.waksai;
  const w0 = sampleWindVector(18.76, 73.45, profile, 0, 12);
  const w1 = sampleWindVector(18.76, 73.45, profile, 3.7, 12);
  const w2 = sampleWindVector(18.76, 73.45, profile, 41.2, 12);
  assert.deepEqual(w0, w1);
  assert.deepEqual(w0, w2);

  const profileWithPlumeMarkers = {
    ...profile,
    markers: [
      { layer: 'infra' as const, name: 'Highway', category: 'highway', lat: 18.76, lon: 73.45 },
      { layer: 'infra' as const, name: 'MIDC', category: 'industrial', lat: 18.76, lon: 73.45 },
      { layer: 'forest' as const, name: 'Woods', category: 'forest', lat: 18.76, lon: 73.45 },
    ],
  };
  assert.equal(
    sampleAqiField(18.76, 73.45, profileWithPlumeMarkers, 12),
    sampleAqiField(18.76, 73.45, { ...profile, markers: [] }, 12),
    'AQI sampler must not invent +10/-8 local plumes around highway/industrial/forest markers'
  );
});

test('sampleRealTerrestrialField(forest) renders ONLY real OSM polygons (zero synthetic reserve blobs or Ghats strip)', () => {
  const emptyForestProfile = {
    ...EXAMPLE_SNAPSHOTS.waksai,
    markers: [],
    layers: {
      ...EXAMPLE_SNAPSHOTS.waksai.layers,
      forest: {
        ...EXAMPLE_SNAPSHOTS.waksai.layers.forest,
        value: {
          protected_count: 0,
          wooded_count: 0,
          bhuvan_layer: 'lulc:MH_LULC50K_1516',
          wms_url: 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/lulc/wms',
          summary: 'No forest polygons',
          features: [],
        },
      },
    },
  };

  // Previously synthetic blobs / Ghats strip returned > 0.5 here; must now return null when no OSM polygon covers them
  assert.equal(sampleRealTerrestrialField('forest', 20.23, 79.35, emptyForestProfile), null, 'Tadoba without OSM polygon must be null');
  assert.equal(sampleRealTerrestrialField('forest', 17.42, 73.76, emptyForestProfile), null, 'Sahyadri without OSM polygon must be null');
  assert.equal(sampleRealTerrestrialField('forest', 18.76, 73.45, emptyForestProfile), null, 'Western Ghats strip must be removed');

  // Inside a real OSM forest / protected_area polygon returns 0.82 / 0.95
  const withPolygonProfile = {
    ...emptyForestProfile,
    layers: {
      ...emptyForestProfile.layers,
      forest: {
        ...emptyForestProfile.layers.forest,
        value: {
          protected_count: 1,
          wooded_count: 1,
          bhuvan_layer: 'lulc:MH_LULC50K_1516',
          wms_url: 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/lulc/wms',
          summary: '2 polygons',
          features: [
            {
              name: 'Karla Wood',
              category: 'forest',
              lat: 18.76,
              lon: 73.45,
              distance_km: 0.2,
              geometry: [
                [18.755, 73.445],
                [18.755, 73.455],
                [18.765, 73.455],
                [18.765, 73.445],
              ] as Array<[number, number]>,
            },
            {
              name: 'Sanctuary Zone',
              category: 'protected_area',
              lat: 18.78,
              lon: 73.47,
              distance_km: 2.1,
              geometry: [
                [18.775, 73.465],
                [18.775, 73.475],
                [18.785, 73.475],
                [18.785, 73.465],
              ] as Array<[number, number]>,
            },
          ],
        },
      },
    },
  };
  assert.equal(sampleRealTerrestrialField('forest', 18.76, 73.45, withPolygonProfile), 0.82);
  assert.equal(sampleRealTerrestrialField('forest', 18.78, 73.47, withPolygonProfile), 0.95);
  assert.equal(sampleRealTerrestrialField('forest', 18.72, 73.42, withPolygonProfile), null);
});

test('getLayerLegendScale uses honest accuracy and resolution disclosures across layers', () => {
  const profile = EXAMPLE_SNAPSHOTS.waksai;
  const aqiLegend = getLayerLegendScale('aqi', profile);
  assert.ok(aqiLegend.description.includes('CAMS Global ~0.4° (~45 km); local variation not resolved.'));

  const rainLegend = getLayerLegendScale('rainfall', profile);
  assert.ok(rainLegend.description.includes('IMD 1971–2020 (50-yr)'));
  assert.ok(rainLegend.description.includes('IDW'));

  const gwLegend = getLayerLegendScale('groundwater', profile);
  assert.ok(gwLegend.title.toLowerCase().includes('no live telemetry'));
  assert.ok(gwLegend.description.toLowerCase().includes('no live well telemetry'));
});

