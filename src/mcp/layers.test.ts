import assert from 'node:assert/strict';
import test from 'node:test';
import type { AreaProfile } from '../types/geo';
import { StaleTtlCache } from './cache';
import { classifyOverpassElements } from './clients';
import { MH_DISTRICTS } from './data/mhDistricts';
import { MH_MINERALS_36 } from './data/mhMinerals';
import { MH_SOIL_BY_DISTRICT } from './data/mhSoilByDistrict';
import { computeSlopeAndAspect } from './geo';
import {
  classifyEaqiLabel,
  inferCropSuitability,
  inferMaharashtraSoilClass,
} from './layers';
import {
  buildProfileGeoJson,
  escapeHtml,
  generateStandaloneMapHtml,
  inspectGeoJsonPayload,
} from './mapBuilder';
import { createEmptyProfile, EXAMPLE_SNAPSHOTS, QUICK_PICK_LOCATIONS } from './presets';
import { handleMcpJsonRpc, MCP_TOOLS } from './registry';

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

test('Captured EXAMPLE_SNAPSHOTS are internally consistent, tagged kind=snapshot, confidence <= medium, and have zero invented markers', () => {
  for (const [key, snap] of Object.entries(EXAMPLE_SNAPSHOTS)) {
    assert.equal(snap.is_snapshot, true, `${key} must be flagged is_snapshot=true`);
    assert.ok(snap.snapshot_captured_at, `${key} must carry a real capture date`);
    assert.notEqual(snap.place.confidence, 'high', `${key} snapshot place confidence must be <= medium`);
    assert.equal(snap.terrain.provenance.kind, 'snapshot');
    assert.notEqual(snap.terrain.provenance.confidence, 'high');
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
});

test('createEmptyProfile boots with zero hard-coded live telemetry and QUICK_PICK_LOCATIONS point to real town coords', () => {
  const empty = createEmptyProfile();
  assert.equal(empty.terrain.value, null);
  assert.equal(empty.layers.aqi.value, null);
  assert.equal(empty.layers.wind.value, null);
  assert.equal(empty.layers.rainfall.value, null);
  assert.equal(empty.markers.length, 0);

  assert.equal(QUICK_PICK_LOCATIONS.chandrapur.lat, 19.9615);
  assert.equal(QUICK_PICK_LOCATIONS.chandrapur.lon, 79.2961);
  assert.equal(QUICK_PICK_LOCATIONS.ratnagiri.lat, 16.9902);
  assert.equal(QUICK_PICK_LOCATIONS.ratnagiri.lon, 73.312);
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
  assert.equal(classifyEaqiLabel(75), 'Moderate');

  const konkanCrops = inferCropSuitability(2050, 91, 180, 'Konkan', 'South Konkan Coastal Zone');
  assert.ok(konkanCrops.dominant_crops.some((c) => c.includes('Mango')));

  const vidarbhaCrops = inferCropSuitability(1050, 86, 240, 'Nagpur', 'Eastern Vidarbha');
  assert.ok(vidarbhaCrops.dominant_crops.includes('Cotton'));
});

test('inspectGeoJsonPayload strips accidental PII / 7-12 owner properties and validates geometry', () => {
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
});

test('buildProfileGeoJson and generateStandaloneMapHtml produce valid escaped exports', () => {
  const fc = buildProfileGeoJson(EXAMPLE_SNAPSHOTS.waksai);
  assert.equal(fc.type, 'FeatureCollection');
  assert.ok(fc.features.length >= 2);

  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  const html = generateStandaloneMapHtml(EXAMPLE_SNAPSHOTS.chandrapur);
  assert.ok(html.includes('<!DOCTYPE html>'));
  assert.ok(html.includes('Chandrapur'));
  assert.ok(html.includes('ISRO Bhuvan'));
});

test('MCP JSON-RPC 2.0 handler supports initialize, tools/list, and tools/call', async () => {
  const init = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal((init.result as { serverInfo: { name: string } }).serverInfo.name, 'maharashtra-geo-mcp');

  const list = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const tools = (list.result as { tools: unknown[] }).tools;
  assert.equal(tools.length, MCP_TOOLS.length);
  assert.ok(tools.length >= 16);

  const call = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'get_mh_minerals', arguments: { place_or_coords: '19.9615,79.2961' } },
  });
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
  const soilStructured = (
    soilFallbackCall.result as {
      structuredContent: { result: { value: { data_tier: string; inferred_class: string } } };
    }
  ).structuredContent;
  assert.equal(soilStructured.result.value.data_tier, 'district_fallback');
  assert.match(soilStructured.result.value.inferred_class, /Lateritic/);
});
