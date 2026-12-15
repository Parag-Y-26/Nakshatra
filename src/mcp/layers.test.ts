import assert from 'node:assert/strict';
import test from 'node:test';
import type { AreaProfile } from '../types/geo';
import { computeEaqi, computeEaqiBreakdown } from './aqi';
import { QueuedRateLimiter, StaleTtlCache } from './cache';
import {
  buildOverpassSplitQueries,
  buildSoilGridsCacheKey,
  classifyOverpassElements,
  getNominatimUserAgent,
  parseWmsCapabilitiesXml,
  pickHourlyAtCurrent,
  type OverpassRawElement,
} from './clients';
import { MH_DISTRICTS } from './data/mhDistricts';
import { MH_DISTRICT_RAINFALL_MM, MH_MINERAL_DEPOSITS } from './data/mhGeoAtlas';
import { MH_MINERALS_36 } from './data/mhMinerals';
import { MH_SOIL_BY_DISTRICT } from './data/mhSoilByDistrict';
import { computeSlopeAndAspect, resolveDistrict } from './geo';
import {
  buildAreaProfile,
  buildGroundwaterLayer,
  buildWindLayer,
  classifyEaqiLabel,
  fetchAgmarknetRecordsForDistrict,
  inferCropSuitability,
  inferMaharashtraSoilClass,
} from './layers';
import {
  buildProfileGeoJson,
  escapeHtml,
  inspectGeoJsonPayload,
} from './mapBuilder';
import { createEmptyProfile, EXAMPLE_SNAPSHOTS, QUICK_PICK_LOCATIONS } from './presets';
import { handleMcpJsonRpc, MCP_TOOLS } from './registry';
import { generateStandaloneMapHtml } from './standaloneMapHtml';

const FORBIDDEN_MARKER_LAYERS = new Set(['groundwater', 'minerals', 'crops', 'soil']);

/**
 * Reusable internal-consistency validator for any AreaProfile (live or captured snapshot):
 * - Recomputes slope, aspect, cardinal direction, and relief from the profile's own 5-point stencil.
 * - Verifies rainfall monthly_mm sums to annual_mm and Jun..Sep sums to monsoon_mm (tolerance 0.1).
 * - Verifies district-level layers never emit invented markers.
 */
function assertAreaProfileConsistent(profile: AreaProfile, label: string): void {
  const terrain = profile.terrain.value;
  if (terrain) {
    assert.equal(terrain.stencil.length, 5, `${label}: terrain stencil must have 5 points`);
    const byLabel = Object.fromEntries(terrain.stencil.map((p) => [p.label, p.elevation_m])) as Record<
      'center' | 'north' | 'south' | 'east' | 'west',
      number
    >;
    const recomputed = computeSlopeAndAspect(
      byLabel.center,
      byLabel.north,
      byLabel.south,
      byLabel.east,
      byLabel.west,
      500
    );
    assert.ok(
      Math.abs(terrain.slope_deg - recomputed.slope_deg) <= 0.1,
      `${label}: stated slope ${terrain.slope_deg}° != recomputed ${recomputed.slope_deg}°`
    );
    const aspectDiff = Math.min(
      Math.abs(terrain.aspect_deg - recomputed.aspect_deg),
      360 - Math.abs(terrain.aspect_deg - recomputed.aspect_deg)
    );
    assert.ok(
      aspectDiff <= 0.1,
      `${label}: stated aspect ${terrain.aspect_deg}° != recomputed ${recomputed.aspect_deg}°`
    );
    assert.equal(terrain.aspect_cardinal, recomputed.aspect_cardinal);
    assert.ok(
      Math.abs(terrain.relief_m - recomputed.relief_m) <= 0.1,
      `${label}: stated relief ${terrain.relief_m} m != recomputed ${recomputed.relief_m} m`
    );
  }

  const rain = profile.layers.rainfall.value;
  if (rain) {
    assert.equal(rain.monthly_mm.length, 12, `${label}: rainfall must have 12 months`);
    const annualSum = rain.monthly_mm.reduce((acc, v) => acc + v, 0);
    const monsoonSum = rain.monthly_mm.slice(5, 9).reduce((acc, v) => acc + v, 0);
    assert.ok(
      Math.abs(annualSum - rain.annual_mm) <= 0.1,
      `${label}: sum(monthly_mm)=${annualSum.toFixed(2)} != annual_mm=${rain.annual_mm}`
    );
    assert.ok(
      Math.abs(monsoonSum - rain.monsoon_mm) <= 0.1,
      `${label}: sum(Jun..Sep)=${monsoonSum.toFixed(2)} != monsoon_mm=${rain.monsoon_mm}`
    );
  }

  for (const m of profile.markers) {
    assert.equal(
      FORBIDDEN_MARKER_LAYERS.has(m.layer),
      false,
      `${label}: district layer "${m.layer}" must not emit invented map markers`
    );
  }
}

test('Captured EXAMPLE_SNAPSHOTS derive district, stencil slope/aspect, EEA 2024 EAQI, and rainfall IMD normal consistently', () => {
  for (const [key, snap] of Object.entries(EXAMPLE_SNAPSHOTS)) {
    assert.equal(snap.is_snapshot, true, `${key} must be flagged is_snapshot=true`);
    assert.ok(snap.snapshot_captured_at, `${key} must carry a real capture date`);
    assert.notEqual(snap.place.confidence, 'high', `${key} snapshot place confidence must be <= medium`);
    assert.equal(snap.terrain.provenance.kind, 'snapshot');
    assert.notEqual(snap.terrain.provenance.confidence, 'high');

    // Stored district must match resolveDistrict(lat, lon)
    const resolved = resolveDistrict(snap.place.lat, snap.place.lon);
    assert.ok(resolved, `${key} coordinates must resolve inside Maharashtra`);
    assert.equal(snap.place.district, resolved.district.name, `${key} district mismatch`);
    assert.equal(snap.place.division, resolved.district.division, `${key} division mismatch`);
    assert.equal(snap.district_summary?.district_id, resolved.district.id);

    // Stored EAQI and label must match EEA 2024 computeEaqi(pollutants)
    const aqiVal = snap.layers.aqi.value;
    assert.ok(aqiVal, `${key} snapshot must include AQI value`);
    const expectedEaqi = computeEaqi({
      pm2_5: aqiVal.pm2_5,
      pm10: aqiVal.pm10,
      no2: aqiVal.no2,
      o3: aqiVal.o3,
    });
    assert.equal(aqiVal.eaqi, expectedEaqi, `${key} EAQI must match computeEaqi(pollutants)`);
    assert.equal(aqiVal.status_label, classifyEaqiLabel(expectedEaqi));

    // Rainfall must clearly separate NASA POWER point climatology from IMD district normal
    const rainVal = snap.layers.rainfall.value;
    assert.ok(rainVal, `${key} snapshot must include rainfall value`);
    assert.equal(
      rainVal.imd_district_normal_mm,
      MH_DISTRICT_RAINFALL_MM[resolved.district.id],
      `${key} imd_district_normal_mm must match MH_DISTRICT_RAINFALL_MM`
    );
    assert.ok(
      rainVal.climatology_source?.includes('NASA POWER'),
      `${key} rainfall climatology_source must identify NASA POWER point climatology`
    );

    for (const [layerKey, layerResult] of Object.entries(snap.layers)) {
      assert.equal(layerResult.provenance.kind, 'snapshot', `${key}.${layerKey} must have kind=snapshot`);
      assert.notEqual(
        layerResult.provenance.confidence,
        'high',
        `${key}.${layerKey} confidence must be <= medium`
      );
    }
    assertAreaProfileConsistent(snap, `snapshot:${key}`);
  }

  // Ratnagiri specifically separates NASA POWER point climatology from IMD 3420 mm district normal
  assert.equal(EXAMPLE_SNAPSHOTS.ratnagiri.layers.rainfall.value?.imd_district_normal_mm, 3420);
  assert.ok(EXAMPLE_SNAPSHOTS.ratnagiri.layers.rainfall.summary.includes('NASA POWER point climatology'));
  assert.ok(EXAMPLE_SNAPSHOTS.ratnagiri.layers.rainfall.summary.includes('3420'));
});

test('createEmptyProfile boots with zero hard-coded live telemetry and QUICK_PICK_LOCATIONS derive districts from resolveDistrict', () => {
  const empty = createEmptyProfile();
  assert.equal(empty.terrain.value, null);
  assert.equal(empty.layers.aqi.value, null);
  assert.equal(empty.layers.wind.value, null);
  assert.equal(empty.layers.rainfall.value, null);
  assert.equal(empty.markers.length, 0);

  assert.equal(QUICK_PICK_LOCATIONS.waksai.lat, 18.76363);
  assert.equal(QUICK_PICK_LOCATIONS.waksai.lon, 73.45275);
  assert.equal(QUICK_PICK_LOCATIONS.chandrapur.lat, 19.9615);
  assert.equal(QUICK_PICK_LOCATIONS.chandrapur.lon, 79.2961);
  assert.equal(QUICK_PICK_LOCATIONS.ratnagiri.lat, 16.9902);
  assert.equal(QUICK_PICK_LOCATIONS.ratnagiri.lon, 73.312);

  for (const pick of Object.values(QUICK_PICK_LOCATIONS)) {
    const resolved = resolveDistrict(pick.lat, pick.lon);
    assert.ok(resolved);
    assert.equal(pick.district, resolved.district.name);
    assert.equal(pick.division, resolved.district.division);
  }
});

test('Every single one of the 36 Maharashtra districts has cited mineral and soil fallback data', () => {
  for (const dist of MH_DISTRICTS) {
    const mineral = MH_MINERALS_36[dist.id];
    assert.ok(mineral, `Missing mineral entry for ${dist.id}`);
    assert.ok(mineral.citations.length >= 1, `Missing citation for ${dist.id}`);
    for (const cit of mineral.citations) {
      assert.ok(cit.authority.length > 0 && cit.url.startsWith('https://'));
    }

    const soil = MH_SOIL_BY_DISTRICT[dist.id];
    assert.ok(soil, `Missing soil fallback for ${dist.id}`);
    assert.ok(soil.clay_pct + soil.sand_pct + soil.silt_pct === 100);
  }
});

test('StaleTtlCache serves fresh entries and falls back to stale data on upstream error', async () => {
  const cache = new StaleTtlCache(10);
  const first = await cache.getOrFetch('k1', 5, async () => ({ v: 42 }));
  assert.equal(first.fromCache, false);
  assert.equal(first.stale, false);
  assert.equal(first.value.v, 42);

  await new Promise((r) => setTimeout(r, 15));
  const fallback = await cache.getOrFetch<{ v: number }>('k1', 5, async () => {
    throw new Error('Upstream 504');
  });
  assert.equal(fallback.fromCache, true);
  assert.equal(fallback.stale, true);
  assert.equal(fallback.value.v, 42);
});

test('classifyOverpassElements categorizes infra, forest, and surface water accurately', () => {
  const res = classifyOverpassElements(
    [
      { type: 'way', center: { lat: 18.758, lon: 73.449 }, tags: { highway: 'motorway', name: 'Mumbai-Pune Expressway' } },
      { type: 'node', lat: 18.752, lon: 73.481, tags: { railway: 'station', name: 'Malavli' } },
      { type: 'way', center: { lat: 18.781, lon: 73.470 }, tags: { boundary: 'protected_area', name: 'Karla Reserve' } },
      { type: 'way', center: { lat: 18.749, lon: 73.462 }, tags: { waterway: 'river', name: 'Indrayani River' } },
    ],
    18.76363,
    73.45275
  );
  assert.equal(res.infra.counts.highways, 1);
  assert.equal(res.infra.counts.railways, 1);
  assert.equal(res.forest.protected_count, 1);
  assert.equal(res.surface_water.counts.rivers_streams, 1);
});

test('Soil class and crop suitability inference tag regional classes honestly', () => {
  assert.match(inferMaharashtraSoilClass(36, 40, 5.6, 'Konkan'), /Lateritic.*inferred/);
  assert.match(inferMaharashtraSoilClass(52, 20, 7.6, 'Nagpur'), /Black Cotton.*inferred/);
  assert.equal(classifyEaqiLabel(75), 'Poor');

  const konkanCrops = inferCropSuitability(2050, 91, 180, 'Konkan', 'South Konkan Coastal Zone');
  assert.ok(konkanCrops.dominant_crops.some((c) => c.includes('Mango')));

  const vidarbhaCrops = inferCropSuitability(1050, 86, 240, 'Nagpur', 'Eastern Vidarbha');
  assert.ok(vidarbhaCrops.dominant_crops.includes('Cotton'));
});

test('inspectGeoJsonPayload strips accidental PII / 7-12 owner properties and validates real Maharashtra polygon membership', () => {
  const { inspection, normalized } = inspectGeoJsonPayload({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { mineral: 'Bauxite', owner_name: 'Redacted PII', gat_owner: 'Secret' },
        geometry: { type: 'Point', coordinates: [73.457, 17.283] },
      },
    ],
  });
  assert.equal(inspection.feature_count, 1);
  assert.equal(inspection.within_maharashtra, true);
  assert.ok(inspection.warnings.some((w) => w.includes('owner_name')));
  assert.equal('owner_name' in normalized.features[0].properties, false);
  assert.equal(normalized.features[0].properties.mineral, 'Bauxite');

  // Out-of-state polygons/points inside the rectangular bounding box must return within_maharashtra = false
  const outsideGeoJsonCases: Array<[string, number, number]> = [
    ['Goa (Panaji)', 73.8278, 15.4909],
    ['Karnataka (Belagavi)', 74.4977, 15.8497],
    ['Arabian Sea', 71.0, 18.0],
  ];
  for (const [label, lon, lat] of outsideGeoJsonCases) {
    const outRes = inspectGeoJsonPayload({
      type: 'Feature',
      properties: { place: label },
      geometry: { type: 'Point', coordinates: [lon, lat] },
    });
    assert.equal(
      outRes.inspection.within_maharashtra,
      false,
      `${label} GeoJSON must report within_maharashtra = false`
    );
    assert.ok(outRes.inspection.warnings.some((w) => w.includes('outside Maharashtra')));
  }
});

test('buildProfileGeoJson and generateStandaloneMapHtml produce valid offline escaped exports', () => {
  const fc = buildProfileGeoJson(EXAMPLE_SNAPSHOTS.waksai);
  assert.equal(fc.type, 'FeatureCollection');
  assert.ok(fc.features.length >= 2);

  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  const html = generateStandaloneMapHtml(EXAMPLE_SNAPSHOTS.chandrapur);
  assert.ok(html.includes('<!DOCTYPE html>'));
  assert.ok(html.includes('Chandrapur'));
  assert.ok(html.includes('ISRO Bhuvan'));
  // Task F.5: Offline Leaflet inlined, zero external unpkg CDN dependencies
  assert.equal(html.includes('unpkg.com'), false, 'Standalone HTML must not reference unpkg.com CDN');
  assert.ok(html.includes('leaflet-container'), 'Standalone HTML must inline local Leaflet CSS');
  assert.ok(html.includes('L.map('), 'Standalone HTML must inline local Leaflet JS');
});

test('classifyEaqiLabel matches official EEA European Air Quality Index band boundaries', () => {
  assert.equal(classifyEaqiLabel(null), 'Unknown');
  assert.equal(classifyEaqiLabel(0), 'Good');
  assert.equal(classifyEaqiLabel(20), 'Good');
  assert.equal(classifyEaqiLabel(21), 'Fair');
  assert.equal(classifyEaqiLabel(40), 'Fair');
  assert.equal(classifyEaqiLabel(41), 'Moderate');
  assert.equal(classifyEaqiLabel(60), 'Moderate');
  assert.equal(classifyEaqiLabel(61), 'Poor');
  assert.equal(classifyEaqiLabel(80), 'Poor');
  assert.equal(classifyEaqiLabel(81), 'Very poor');
  assert.equal(classifyEaqiLabel(100), 'Very poor');
  assert.equal(classifyEaqiLabel(101), 'Extremely poor');
  assert.equal(classifyEaqiLabel(160), 'Extremely poor');
});

test('computeEaqi implements EEA 2024 breakpoints across 10+ hand-checked cases including Ratnagiri = 58', () => {
  // Hand-checked Ratnagiri case: O3=118 in [100..120 -> 40..60] => 40 + (18/20)*20 = 58
  const ratnagiri = computeEaqiBreakdown({ pm2_5: 22.4, pm10: 31.2, no2: 1.5, o3: 118.0 });
  assert.equal(ratnagiri.eaqi, 58);
  assert.equal(ratnagiri.dominant_pollutant, 'o3');
  assert.equal(ratnagiri.status_label, 'Moderate');

  const handCheckedCases: Array<{
    name: string;
    input: Parameters<typeof computeEaqi>[0];
    expected: number | null;
    expectedLabel: string;
  }> = [
    // 1. Clean Good band: PM2.5 = 2.5 -> 10
    { name: 'PM2.5 Good midpoint', input: { pm2_5: 2.5 }, expected: 10, expectedLabel: 'Good' },
    // 2. Exact Good/Fair boundary: PM2.5 = 5 -> 20
    { name: 'PM2.5 Good/Fair boundary', input: { pm2_5: 5 }, expected: 20, expectedLabel: 'Good' },
    // 3. PM2.5 Fair midpoint: 10 in [5..15 -> 20..40] -> 30
    { name: 'PM2.5 Fair midpoint', input: { pm2_5: 10 }, expected: 30, expectedLabel: 'Fair' },
    // 4. PM2.5 Poor midpoint: 70 in [50..90 -> 60..80] -> 70
    { name: 'PM2.5 Poor midpoint', input: { pm2_5: 70 }, expected: 70, expectedLabel: 'Poor' },
    // 5. PM10 Moderate: 82.5 in [45..120 -> 40..60] -> 50
    { name: 'PM10 Moderate midpoint', input: { pm10: 82.5 }, expected: 50, expectedLabel: 'Moderate' },
    // 6. NO2 Very poor: 125 in [100..150 -> 80..100] -> 90
    { name: 'NO2 Very poor midpoint', input: { no2: 125 }, expected: 90, expectedLabel: 'Very poor' },
    // 7. SO2 Fair: 30 in [20..40 -> 20..40] -> 30
    { name: 'SO2 Fair midpoint', input: { so2: 30 }, expected: 30, expectedLabel: 'Fair' },
    // 8. O3 Poor (Waksai snapshot): 156 in [120..160 -> 60..80] -> 78
    { name: 'Waksai snapshot pollutants', input: { pm2_5: 42.6, pm10: 45.5, no2: 2.5, o3: 156 }, expected: 78, expectedLabel: 'Poor' },
    // 9. O3 Poor (Chandrapur snapshot): 134 in [120..160 -> 60..80] -> 67
    { name: 'Chandrapur snapshot pollutants', input: { pm2_5: 42.5, pm10: 49.9, no2: 11.1, o3: 134 }, expected: 67, expectedLabel: 'Poor' },
    // 10. O3 Extremely poor extrapolation: 191 above 180 (top band width 20) -> 100 + 11 = 111
    { name: 'Ratnagiri snapshot O3 extremely poor', input: { pm2_5: 35.2, pm10: 37.8, no2: 1.9, o3: 191 }, expected: 111, expectedLabel: 'Extremely poor' },
    // 11. Empty/null input returns null
    { name: 'All-null pollutants', input: { pm2_5: null, pm10: null, no2: null, o3: null }, expected: null, expectedLabel: 'Unknown' },
  ];

  for (const tc of handCheckedCases) {
    const score = computeEaqi(tc.input);
    assert.equal(score, tc.expected, `${tc.name}: expected ${tc.expected}, got ${score}`);
    assert.equal(classifyEaqiLabel(score), tc.expectedLabel, `${tc.name}: label mismatch`);
  }
});

test('MH_MINERAL_DEPOSITS and MH_MINERALS_36 are 100% consistent across all 31 deposits and Thanewasna copper belongs to Chandrapur', () => {
  // Specific Thanewasna copper regression: belongs in Chandrapur (not Gadchiroli) per DGM/GSI
  assert.equal(
    MH_MINERALS_36.gadchiroli.minerals.some((m) => /thanewasna|copper/i.test(m)),
    false,
    'Gadchiroli must not list Thanewasna copper'
  );
  assert.equal(
    MH_MINERALS_36.gadchiroli.major_deposits.some((d) => /thanewasna/i.test(d)),
    false,
    'Gadchiroli major_deposits must not list Thanewasna'
  );
  assert.equal(
    MH_MINERALS_36.chandrapur.minerals.some((m) => /copper/i.test(m)),
    true,
    'Chandrapur must list Copper (Thanewasna)'
  );
  assert.equal(
    MH_MINERALS_36.chandrapur.major_deposits.some((d) => /thanewasna/i.test(d)),
    true,
    'Chandrapur major_deposits must list Thanewasna'
  );

  // Full cross-check of every single deposit in MH_MINERAL_DEPOSITS
  for (const dep of MH_MINERAL_DEPOSITS) {
    const resolved = resolveDistrict(dep.lat, dep.lon);
    assert.ok(resolved, `Deposit ${dep.id} (${dep.lat}, ${dep.lon}) must resolve inside Maharashtra`);
    assert.equal(
      resolved.district.name.toLowerCase(),
      dep.district.toLowerCase(),
      `Deposit ${dep.id} (${dep.name}) declares district "${dep.district}", but (${dep.lat}, ${dep.lon}) resolves to "${resolved.district.name}"`
    );

    const distEntry = MH_MINERALS_36[resolved.district.id];
    assert.ok(distEntry, `Missing MH_MINERALS_36 entry for ${resolved.district.id}`);
    const commodityKeyword = dep.commodity.toLowerCase().split(' ')[0];
    assert.equal(
      distEntry.minerals.some((m) => m.toLowerCase().includes(commodityKeyword)),
      true,
      `Deposit ${dep.id} (${dep.name}, ${dep.commodity}) is in ${resolved.district.name}, but MH_MINERALS_36.${resolved.district.id}.minerals [${distEntry.minerals.join(', ')}] omits "${dep.commodity}"`
    );
  }
});

test('pickHourlyAtCurrent selects exact match, nearest hour for 15-min timestamps, neighbor fallback, and never throws', () => {
  const hourly = {
    time: [
      '2026-12-15T12:00',
      '2026-12-15T13:00',
      '2026-12-15T14:00',
      '2026-12-15T15:00',
    ],
    soil_moisture_0_to_1cm: [0.18, null, 0.24, 0.26],
  };

  // Exact match
  assert.equal(pickHourlyAtCurrent(hourly, 'soil_moisture_0_to_1cm', '2026-12-15T14:00'), 0.24);
  // 15-minute current.time snaps to nearest hourly slot (14:45 -> 15:00)
  assert.equal(pickHourlyAtCurrent(hourly, 'soil_moisture_0_to_1cm', '2026-12-15T14:45'), 0.26);
  // Null slot at 13:00 falls back to nearest non-null neighbor (12:00 or 14:00)
  const neighborVal = pickHourlyAtCurrent(hourly, 'soil_moisture_0_to_1cm', '2026-12-15T13:00');
  assert.ok(neighborVal === 0.18 || neighborVal === 0.24, `expected neighbor value, got ${neighborVal}`);
  // Missing/all-null arrays return null safely without throwing
  assert.equal(pickHourlyAtCurrent(undefined, 'soil_moisture_0_to_1cm', '2026-12-15T14:00'), null);
  assert.equal(
    pickHourlyAtCurrent({ time: ['2026-12-15T14:00'], soil_moisture_0_to_1cm: [null] }, 'soil_moisture_0_to_1cm', '2026-12-15T14:00'),
    null
  );
});

test('StaleTtlCache enforces LRU eviction and QueuedRateLimiter enforces spacing and AbortSignal cancellation', async () => {
  const cache = new StaleTtlCache(2);
  cache.set('a', 1, 60_000);
  cache.set('b', 2, 60_000);
  // Touch 'a' so 'b' becomes least-recently-used
  assert.equal(cache.get<number>('a')?.value, 1);
  cache.set('c', 3, 60_000);
  assert.equal(cache.get<number>('a')?.value, 1);
  assert.equal(cache.get<number>('b'), undefined);
  assert.equal(cache.get<number>('c')?.value, 3);

  const limiter = new QueuedRateLimiter(40);
  const t0 = Date.now();
  await limiter.run(async () => 'first');
  await limiter.run(async () => 'second');
  assert.ok(Date.now() - t0 >= 30, 'second call should respect minimum interval spacing');

  const slowLimiter = new QueuedRateLimiter(500);
  await slowLimiter.run(async () => 'prime');
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 15);
  await assert.rejects(
    () => slowLimiter.run(async () => 'should-abort', ac.signal),
    (err: unknown) => err instanceof Error && err.name === 'AbortError'
  );
});

test('SoilGrids cache key rounds to 3 decimals and Nominatim User-Agent omits placeholder example.org', () => {
  assert.equal(buildSoilGridsCacheKey(18.76363, 73.45275), 'soilgrids:18.764:73.453');
  const prevUa = process.env.NOMINATIM_USER_AGENT;
  const prevLegacy = process.env.MH_GEO_USER_AGENT;
  try {
    delete process.env.NOMINATIM_USER_AGENT;
    delete process.env.MH_GEO_USER_AGENT;
    assert.equal(getNominatimUserAgent().includes('example.org'), false);
    process.env.NOMINATIM_USER_AGENT = 'nakshatra-test/1.0 (test@maharashtra-geo.local)';
    assert.equal(getNominatimUserAgent(), 'nakshatra-test/1.0 (test@maharashtra-geo.local)');
  } finally {
    if (prevUa === undefined) delete process.env.NOMINATIM_USER_AGENT;
    else process.env.NOMINATIM_USER_AGENT = prevUa;
    if (prevLegacy === undefined) delete process.env.MH_GEO_USER_AGENT;
    else process.env.MH_GEO_USER_AGENT = prevLegacy;
  }
});

test('buildGroundwaterLayer reports no_live_client_implemented honestly without Indian IP excuse', () => {
  const gw = buildGroundwaterLayer(EXAMPLE_SNAPSHOTS.waksai.place);
  assert.equal(gw.status, 'partial');
  assert.equal(gw.value?.telemetry_available, false);
  assert.equal(gw.value?.reason, 'no_live_client_implemented');
  assert.equal(gw.summary.toLowerCase().includes('indian ip'), false);
  assert.equal(gw.warnings.join(' ').toLowerCase().includes('indian ip'), false);
});

test('buildAreaProfile marks aborted/deadline-exceeded upstream layers with status=timeout', async () => {
  const ac = new AbortController();
  ac.abort();
  const profile = await buildAreaProfile('18.76363,73.45275', 2, false, {
    deadlineMs: 50,
    signal: ac.signal,
  });
  assert.equal(profile.place.district, 'Pune');
  assert.equal(profile.terrain.status, 'timeout');
  assert.equal(profile.layers.aqi.status, 'timeout');
  assert.equal(profile.layers.wind.status, 'timeout');
  assert.equal(profile.layers.rainfall.status, 'timeout');
});

test('MCP JSON-RPC 2.0 handler supports initialize, notifications (null -> 202), ping, tools/list, provider schema, and provider_unavailable errors', async () => {
  const init = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.ok(init);
  assert.equal((init.result as { serverInfo: { name: string } }).serverInfo.name, 'maharashtra-geo-mcp');

  // Notifications without `id` MUST return null (server replies HTTP 202 empty body)
  const notif = await handleMcpJsonRpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notif, null);

  // ping with `id` returns empty result object
  const ping = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 99, method: 'ping' });
  assert.deepEqual(ping, { jsonrpc: '2.0', id: 99, result: {} });

  const list = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.ok(list);
  const tools = (list.result as { tools: Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }> }).tools;
  assert.equal(tools.length, MCP_TOOLS.length);
  assert.ok(tools.some((t) => t.name === 'probe_providers'), 'probe_providers must be advertised in MCP_TOOLS');
  const soilTool = tools.find((t) => t.name === 'get_mh_soil');
  assert.ok(soilTool?.inputSchema.properties && 'provider' in soilTool.inputSchema.properties);

  const call = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'get_mh_minerals', arguments: { place_or_coords: '19.9615,79.2961' } },
  });
  assert.ok(call);
  const structured = (call.result as { structuredContent: { result: { value: { minerals: string[] } } } })
    .structuredContent;
  assert.ok(structured.result.value.minerals.includes('Coal'));

  const soilFallbackCall = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'get_mh_soil',
      arguments: { place_or_coords: '16.9902,73.3120', provider: 'nbss_district' },
    },
  });
  assert.ok(soilFallbackCall);
  const soilStructured = (
    soilFallbackCall.result as {
      structuredContent: { result: { value: { data_tier: string; inferred_class: string } } };
    }
  ).structuredContent;
  assert.equal(soilStructured.result.value.data_tier, 'district_fallback');
  assert.match(soilStructured.result.value.inferred_class, /Lateritic/);

  // Unimplemented providers must return explicit provider_unavailable error instead of silent fallback
  const cpcbCall = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: {
      name: 'get_mh_aqi',
      arguments: { place_or_coords: '18.76363,73.45275', provider: 'cpcb_data_gov' },
    },
  });
  assert.ok(cpcbCall);
  const cpcbRes = cpcbCall.result as {
    isError: boolean;
    structuredContent: { error: string; provider_unavailable: boolean; result: { status: string; value: unknown } };
  };
  assert.equal(cpcbRes.isError, true);
  assert.equal(cpcbRes.structuredContent.error, 'provider_unavailable');
  assert.equal(cpcbRes.structuredContent.provider_unavailable, true);
  assert.equal(cpcbRes.structuredContent.result.status, 'error');
  assert.equal(cpcbRes.structuredContent.result.value, null);

  const imdCall = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: {
      name: 'get_mh_rainfall',
      arguments: { place_or_coords: '18.76363,73.45275', provider: 'imd_warnings' },
    },
  });
  assert.ok(imdCall);
  const imdRes = imdCall.result as {
    isError: boolean;
    structuredContent: { error: string; provider_unavailable: boolean; result: { status: string; value: unknown } };
  };
  assert.equal(imdRes.isError, true);
  assert.equal(imdRes.structuredContent.error, 'provider_unavailable');
  assert.equal(imdRes.structuredContent.provider_unavailable, true);
  assert.equal(imdRes.structuredContent.result.status, 'error');
  assert.equal(imdRes.structuredContent.result.value, null);
});

test('buildOverpassSplitQueries splits infra, forest, and surface_water with civic priority and out geom', () => {
  const queries = buildOverpassSplitQueries(18.52, 73.85, 2000, 40);
  assert.ok(queries.infra.includes('->.civic;'), 'infra query must collect civic nodes before roads');
  assert.ok(queries.infra.includes('.civic out center'), 'infra query must emit civic features with own quota');
  assert.ok(queries.infra.includes('.roads out geom'), 'infra query must emit highways with separate cap');
  assert.ok(queries.forest.includes('nature_reserve|park') && queries.forest.includes('out geom 40;'));
  assert.ok(queries.surface_water.includes('waterway') && queries.surface_water.includes('out geom 40;'));
});

test('classifyOverpassElements prevents highway starvation, dedupes by OSM id, preserves unnamed features, and keeps counts === features.length', () => {
  const elements: OverpassRawElement[] = [];
  // 50 highways that previously starved hospitals/rail/substations
  for (let i = 1; i <= 50; i++) {
    elements.push({
      type: 'way',
      id: 1000 + i,
      center: { lat: 18.52 + i * 0.0005, lon: 73.85 },
      geometry: [
        { lat: 18.52 + i * 0.0005, lon: 73.848 },
        { lat: 18.52 + i * 0.0005, lon: 73.852 },
      ],
      tags: { highway: 'primary', name: `Urban Arterial ${i}` },
    });
  }
  // Civic nodes that must NOT be dropped
  elements.push(
    { type: 'node', id: 2001, lat: 18.521, lon: 73.851, tags: { amenity: 'hospital', name: 'Sassoon Hospital' } },
    { type: 'node', id: 2002, lat: 18.522, lon: 73.852, tags: { amenity: 'hospital', name: 'KEM Hospital' } },
    { type: 'node', id: 2003, lat: 18.528, lon: 73.874, tags: { railway: 'station', name: 'Pune Junction' } },
    { type: 'way', id: 2004, center: { lat: 18.525, lon: 73.86 }, tags: { power: 'substation', name: 'Shivajinagar 132kV' } },
    // Duplicate OSM element (same type + id) should be deduped to 1
    { type: 'node', id: 2001, lat: 18.521, lon: 73.851, tags: { amenity: 'hospital', name: 'Sassoon Hospital' } },
    // 3 distinct unnamed lakes with different OSM IDs must NOT collapse into one
    {
      type: 'way',
      id: 3001,
      geometry: [
        { lat: 18.51, lon: 73.84 },
        { lat: 18.511, lon: 73.841 },
        { lat: 18.51, lon: 73.842 },
      ],
      tags: { natural: 'water' },
    },
    {
      type: 'way',
      id: 3002,
      geometry: [
        { lat: 18.515, lon: 73.845 },
        { lat: 18.516, lon: 73.846 },
        { lat: 18.515, lon: 73.847 },
      ],
      tags: { natural: 'water' },
    },
    {
      type: 'way',
      id: 3003,
      geometry: [
        { lat: 18.518, lon: 73.848 },
        { lat: 18.519, lon: 73.849 },
        { lat: 18.518, lon: 73.85 },
      ],
      tags: { natural: 'water' },
    }
  );

  const classified = classifyOverpassElements(elements, 18.52, 73.85, {
    limitPerCategory: 40,
  });

  // Civic features preserved despite 50 highways
  assert.equal(classified.infra.counts.hospitals, 2, 'duplicate Sassoon hospital deduped, both hospitals kept');
  assert.equal(classified.infra.counts.railways, 1);
  assert.equal(classified.infra.counts.substations, 1);
  assert.equal(classified.infra.truncated, true, '50 highways + 4 civic exceeds limit 40 -> truncated=true');
  const infraCountSum =
    classified.infra.counts.highways +
    classified.infra.counts.railways +
    classified.infra.counts.hospitals +
    classified.infra.counts.substations +
    classified.infra.counts.industrial;
  assert.equal(infraCountSum, classified.infra.features.length, 'infra counts must equal features.length');

  // Unnamed lakes preserved with deterministic suffixes + real geometry
  assert.equal(classified.surface_water.counts.lakes_wetlands, 3);
  assert.equal(classified.surface_water.features.length, 3);
  assert.deepEqual(
    classified.surface_water.features.map((f) => f.name),
    ['Unnamed lake #1', 'Unnamed lake #2', 'Unnamed lake #3']
  );
  for (const f of classified.surface_water.features) {
    assert.equal(f.unnamed, true);
    assert.ok(f.osm_id?.startsWith('way/'));
    assert.ok(f.geometry && f.geometry.length === 3);
  }
});

test('buildWindLayer computes climatology_ann_kmh and keeps all wind summary units in km/h', () => {
  const wind = buildWindLayer(
    {
      data: {
        wind_speed_10m: 14.2,
        wind_direction_10m: 260,
        wind_gusts_10m: 22.4,
        wind_speed_80m: 21.5,
        soil_temperature_0cm: null,
        soil_moisture_0_to_1cm: null,
        time: '2026-12-15T12:00',
      },
      stale: false,
    },
    {
      data: {
        monthly_mm: new Array(12).fill(80),
        annual_mm: 960,
        monsoon_mm: 720,
        monsoon_pct: 75,
        wind_ann_ms: 3.5,
        mean_temp_c: 26,
      },
      stale: false,
    },
    false
  );

  assert.equal(wind.value?.climatology_ann_ms, 3.5);
  assert.equal(wind.value?.climatology_ann_kmh, 12.6);
  assert.ok(wind.summary.includes('12.6 km/h'), `expected 12.6 km/h in summary, got: ${wind.summary}`);
  assert.equal(wind.summary.includes('m/s'), false, `wind summary must not mix m/s: ${wind.summary}`);
});

test('parseWmsCapabilitiesXml verifies EPSG:3857, falls back to EPSG:4326, and flags missing layers & ServiceExceptionReport', () => {
  const wms3857Xml = `
    <WMT_MS_Capabilities version="1.1.1">
      <Capability>
        <Layer>
          <SRS>EPSG:4326</SRS>
          <SRS>EPSG:3857</SRS>
          <Layer><Name>lulc:MH_LULC50K_1516</Name></Layer>
        </Layer>
      </Capability>
    </WMT_MS_Capabilities>`;
  const r1 = parseWmsCapabilitiesXml(wms3857Xml, [{ id: 'lulc', wmsLayer: 'lulc:MH_LULC50K_1516' }]).lulc;
  assert.equal(r1.available, true);
  assert.equal(r1.srs, 'EPSG:3857');
  assert.equal(r1.version, '1.1.1');

  const wms4326Xml = `
    <WMS_Capabilities version="1.3.0">
      <Capability>
        <Layer>
          <CRS>EPSG:4326</CRS>
          <Layer><Name>lulc:MH_LULC50K_1516</Name></Layer>
        </Layer>
      </Capability>
    </WMS_Capabilities>`;
  const r2 = parseWmsCapabilitiesXml(wms4326Xml, [{ id: 'lulc', wmsLayer: 'lulc:MH_LULC50K_1516' }]).lulc;
  assert.equal(r2.available, true);
  assert.equal(r2.srs, 'EPSG:4326');
  assert.equal(r2.version, '1.3.0');

  const missingLayer = parseWmsCapabilitiesXml(wms3857Xml, [{ id: 'lulc', wmsLayer: 'lulc:NON_EXISTENT' }]).lulc;
  assert.equal(missingLayer.available, false);
  assert.ok(missingLayer.error?.includes('not advertised'));

  const exceptionXml = `<ServiceExceptionReport><ServiceException>Layer not found</ServiceException></ServiceExceptionReport>`;
  const rErr = parseWmsCapabilitiesXml(exceptionXml, [{ id: 'lulc', wmsLayer: 'lulc:MH_LULC50K_1516' }]).lulc;
  assert.equal(rErr.available, false);
  assert.ok(rErr.error?.includes('Layer not found'));
});

test('inferCropSuitability enforces Konkan coast elevation guard, high-rain paddy/sugarcane guard, and rain-shadow irrigation rules', () => {
  // 1) Western Ghats peak (Pune division, 2500mm, 900m) must NOT get Konkan Mango/Cashew/Coconut
  const ghatsPeak = inferCropSuitability(2500, 92, 900, 'Pune', 'Sub-Montane / Western Ghat Zone');
  assert.equal(
    ghatsPeak.dominant_crops.some((c) => /mango|cashew|coconut/i.test(c)),
    false,
    `Ghats peak at 900m must not suggest Konkan mango/cashew/coconut: ${ghatsPeak.dominant_crops.join(', ')}`
  );

  // 2) Rain-shadow plateau (650mm, 580m, no irrigation) must NOT suggest Paddy or Sugarcane
  const solapurDry = inferCropSuitability(650, 76, 580, 'Pune', 'Scarcity Zone', false);
  assert.equal(
    solapurDry.dominant_crops.some((c) => /paddy|sugarcane/i.test(c)),
    false,
    `Dry Solapur plateau must not suggest paddy or sugarcane: ${solapurDry.dominant_crops.join(', ')}`
  );
  assert.equal(
    solapurDry.kharif_suitable.some((c) => /paddy|sugarcane/i.test(c)),
    false
  );

  // 3) Rain-shadow plateau WITH irrigation evidence (canals/dams) allows irrigated sugarcane, NEVER paddy
  const solapurIrrig = inferCropSuitability(650, 76, 580, 'Pune', 'Scarcity Zone', true);
  assert.equal(
    solapurIrrig.dominant_crops.some((c) => /sugarcane/i.test(c)),
    true,
    'Irrigated rain-shadow zone should allow irrigated sugarcane'
  );
  assert.equal(
    solapurIrrig.dominant_crops.some((c) => /paddy/i.test(c)),
    false,
    'Rain-shadow zone (<800 mm) must never suggest paddy even with irrigation'
  );

  // 4) Low-elevation Konkan coast (2200mm, 60m) DOES suggest Alphonso Mango / Cashew / Coconut
  const konkanCoast = inferCropSuitability(2200, 91, 60, 'Konkan', 'South Konkan Coastal Zone');
  assert.ok(konkanCoast.dominant_crops.some((c) => c.includes('Mango')));
  assert.ok(konkanCoast.dominant_crops.includes('Cashew'));
  assert.ok(konkanCoast.dominant_crops.includes('Coconut'));
});

test('fetchAgmarknetRecordsForDistrict retries renamed districts using legacy Agmarknet names', async () => {
  const queried: string[] = [];
  const mockQuery = async (_resourceId: string, filters?: Record<string, string>) => {
    const name = filters?.district ?? '';
    queried.push(name);
    if (name === 'Ahmednagar' || name === 'Aurangabad' || name === 'Osmanabad') {
      return {
        skipped: false,
        records: [
          {
            commodity: 'Onion',
            market: `${name} APMC`,
            modal_price: '1850',
            min_price: '1500',
            max_price: '2100',
            arrival_date: '14/12/2026',
          },
        ],
      };
    }
    return { skipped: false, records: [] };
  };

  for (const [modern, legacy] of [
    ['Ahilyanagar', 'Ahmednagar'],
    ['Chhatrapati Sambhajinagar', 'Aurangabad'],
    ['Dharashiv', 'Osmanabad'],
  ]) {
    queried.length = 0;
    const res = await fetchAgmarknetRecordsForDistrict(modern, undefined, mockQuery);
    assert.deepEqual(queried, [modern, legacy], `${modern} must retry with ${legacy}`);
    assert.equal(res.queriedDistrict, legacy);
    assert.equal(res.retriedLegacyName, legacy);
    assert.equal(res.records.length, 1);
    assert.equal(res.records[0].commodity, 'Onion');
  }
});

