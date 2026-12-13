import assert from 'node:assert/strict';
import test from 'node:test';
import { StaleTtlCache } from './cache';
import { classifyOverpassElements } from './clients';
import { MH_DISTRICTS } from './data/mhDistricts';
import { MH_MINERALS_36 } from './data/mhMinerals';
import { MH_SOIL_BY_DISTRICT } from './data/mhSoilByDistrict';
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
import { GOLDEN_PRESETS } from './presets';
import { handleMcpJsonRpc, MCP_TOOLS } from './registry';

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
  const fc = buildProfileGeoJson(GOLDEN_PRESETS.waksai);
  assert.equal(fc.type, 'FeatureCollection');
  assert.ok(fc.features.length >= 6);

  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  const html = generateStandaloneMapHtml(GOLDEN_PRESETS.chandrapur);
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
    params: { name: 'get_mh_minerals', arguments: { place_or_coords: 'Chandrapur, Maharashtra' } },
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
      arguments: { place_or_coords: 'Ratnagiri, Maharashtra', provider: 'nbss_district' },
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
