import assert from 'node:assert/strict';
import test from 'node:test';
import type { LiveSpatialGrid } from '../types/geo.ts';
import { isPointInMaharashtra } from './data/mhGeoAtlas.ts';
import { EXAMPLE_SNAPSHOTS } from './presets.ts';
import {
  AQI_COLOR_STOPS,
  bilinearSampleLiveGrid,
  extractMarchingSquaresSegments,
  getLayerLegendScale,
  interpolateColorRamp,
  latToMercatorY,
  mercatorYToLat,
  sampleAqiField,
  sampleRainfallField,
  sampleRealTerrestrialField,
  sampleRegionalScalarField,
  sampleWindVector,
} from './spatialFields.ts';

test('interpolateColorRamp clamps bounds and blends intermediate stops smoothly', () => {
  const low = interpolateColorRamp(AQI_COLOR_STOPS, -0.5);
  const high = interpolateColorRamp(AQI_COLOR_STOPS, 1.5);
  const mid = interpolateColorRamp(AQI_COLOR_STOPS, 0.45);
  assert.deepEqual(low, [22, 163, 74]);
  assert.deepEqual(high, [147, 51, 234]);
  assert.deepEqual(mid, [250, 204, 21]);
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
  const profile = GOLDEN_PRESETS.waksai;
  const ratnagiriRain = sampleRainfallField(16.99, 73.31, profile, 10);
  const solapurRain = sampleRainfallField(17.66, 75.91, profile, 10);
  assert.ok(ratnagiriRain > 2600, `expected Konkan rainfall > 2600 mm, got ${ratnagiriRain}`);
  assert.ok(solapurRain < 800, `expected Solapur rain shadow < 800 mm, got ${solapurRain}`);
  assert.ok(ratnagiriRain > solapurRain * 3.5);
});

test('sampleAqiField and sampleWindVector integrate live multi-point grids accurately', () => {
  const profile = GOLDEN_PRESETS.ratnagiri;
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
