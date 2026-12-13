import test from 'node:test';
import assert from 'node:assert/strict';
import type { AreaProfile } from '../types/geo';
import { MH_DISTRICTS } from './data/mhDistricts';
import { MH_MINERALS_36 } from './data/mhMinerals';
import { MH_SOIL_BY_DISTRICT } from './data/mhSoilByDistrict';
import {
  buildCutawayTerrainGeometry,
  deriveSubsurfaceComposition,
  evaluateWaterTableY,
} from './subsurface3d';
import { buildSolidTerrainMesh, synthesizeFallbackTerrainGrid } from './terrain3d';

function makeMockProfile(districtId: string, annualRainMm: number, measuredMbgl: number | null = null): AreaProfile {
  const dist = MH_DISTRICTS.find((d) => d.id === districtId)!;
  const mineral = MH_MINERALS_36[districtId];
  const soil = MH_SOIL_BY_DISTRICT[districtId];
  const now = new Date().toISOString();
  const baseProv = {
    source: 'Test',
    url: 'https://example.org',
    kind: 'cited' as const,
    retrieved_at: now,
    as_of: null,
    license: 'NDSAP',
    confidence: 'high' as const,
  };

  return {
    place: {
      display_name: `${dist.name}, Maharashtra`,
      short_name: dist.name,
      district: dist.name,
      division: dist.division,
      lat: dist.lat,
      lon: dist.lon,
      bbox: [dist.lat - 0.1, dist.lon - 0.1, dist.lat + 0.1, dist.lon + 0.1],
      source: 'test',
      confidence: 'high',
    },
    radius_km: 4,
    generated_at: now,
    duration_ms: 10,
    terrain: {
      layer: 'terrain',
      status: 'ok',
      summary: '520m',
      value: {
        elevation_m: 520,
        slope_deg: 6,
        aspect_deg: 135,
        aspect_cardinal: 'SE',
        relief_m: 140,
        stencil: [],
      },
      provenance: baseProv,
      warnings: [],
    },
    layers: {
      aqi: { layer: 'aqi', status: 'ok', summary: '', value: null, provenance: baseProv, warnings: [] },
      wind: { layer: 'wind', status: 'ok', summary: '', value: null, provenance: baseProv, warnings: [] },
      rainfall: {
        layer: 'rainfall',
        status: 'ok',
        summary: `${annualRainMm} mm/yr`,
        value: {
          annual_mm: annualRainMm,
          monsoon_mm: Math.round(annualRainMm * 0.8),
          monsoon_pct: 80,
          monthly_mm: new Array(12).fill(annualRainMm / 12),
          mean_temp_c: 26,
        },
        provenance: baseProv,
        warnings: [],
      },
      groundwater: {
        layer: 'groundwater',
        status: 'partial',
        summary: dist.aquifer,
        value: {
          agency: 'GSDA / CGWB',
          aquifer: dist.aquifer,
          nearest_station: measuredMbgl !== null ? 'Test Piezometer' : null,
          distance_km: measuredMbgl !== null ? 2.1 : null,
          water_level_mbgl: measuredMbgl,
          telemetry_available: measuredMbgl !== null,
        },
        provenance: baseProv,
        warnings: [],
      },
      minerals: {
        layer: 'minerals',
        status: 'ok',
        summary: mineral.belt,
        value: {
          district: mineral.district,
          division: dist.division,
          belt: mineral.belt,
          minerals: mineral.minerals,
          major_deposits: mineral.major_deposits,
          notes: mineral.notes,
          citations: mineral.citations,
        },
        provenance: baseProv,
        warnings: [],
      },
      infra: { layer: 'infra', status: 'ok', summary: '', value: null, provenance: baseProv, warnings: [] },
      forest: { layer: 'forest', status: 'ok', summary: '', value: null, provenance: baseProv, warnings: [] },
      soil: {
        layer: 'soil',
        status: 'ok',
        summary: soil.inferred_class,
        value: {
          inferred_class: soil.inferred_class,
          texture_label: soil.texture_label,
          clay_pct: soil.clay_pct,
          sand_pct: soil.sand_pct,
          silt_pct: soil.silt_pct,
          ph: soil.typical_ph,
          soc_g_kg: 9,
          moisture_m3_m3: 0.28,
          temp_0cm_c: 27,
          data_tier: 'district_fallback',
        },
        provenance: baseProv,
        warnings: [],
      },
      surface_water: { layer: 'surface_water', status: 'ok', summary: '', value: null, provenance: baseProv, warnings: [] },
      crops: { layer: 'crops', status: 'ok', summary: '', value: null, provenance: baseProv, warnings: [] },
    },
    markers: [],
    privacy_notice: '',
  };
}

test('Chandrapur derives Gondwana sedimentary aquifer with Coal, Limestone, and Iron Ore', () => {
  const comp = deriveSubsurfaceComposition(makeMockProfile('chandrapur', 1240));
  assert.equal(comp.hasAquifer, true);
  assert.equal(comp.hasGroundwater, true);
  assert.equal(comp.aquifer.archetype, 'gondwana_sedimentary');
  assert.equal(comp.hasMajorMinerals, true);
  const ids = comp.minerals.map((m) => m.id);
  assert.ok(ids.includes('coal'), 'expected coal seam in Chandrapur');
  assert.ok(ids.includes('iron_ore'), 'expected iron ore lode in Chandrapur');
  assert.ok(ids.includes('limestone'), 'expected limestone stratum in Chandrapur');
});

test('Kolhapur derives high-rainfall laterite aquifer and shallow plateau bauxite lens', () => {
  const comp = deriveSubsurfaceComposition(makeMockProfile('kolhapur', 2250));
  assert.equal(comp.aquifer.archetype, 'laterite');
  assert.equal(comp.hasMajorMinerals, true);
  assert.equal(comp.minerals[0].id, 'bauxite');
  assert.equal(comp.minerals[0].geometryKind, 'lens');
  assert.ok(comp.groundwater.depthMbgl < 10, `expected shallow water table < 10 m, got ${comp.groundwater.depthMbgl}`);
});

test('Pune honestly models fractured basalt aquifer without fabricating metallic ore belts', () => {
  const comp = deriveSubsurfaceComposition(makeMockProfile('pune', 1100));
  assert.equal(comp.aquifer.archetype, 'fractured_basalt');
  assert.equal(comp.hasMajorMinerals, false);
  assert.ok(comp.minerals.some((m) => m.id === 'deccan_basalt' && m.category === 'host'));
});

test('Akola detects Purna alluvial saline belt and honors measured well telemetry', () => {
  const comp = deriveSubsurfaceComposition(makeMockProfile('akola', 780, 9.4));
  assert.equal(comp.aquifer.archetype, 'alluvial');
  assert.equal(comp.groundwater.isSalineBelt, true);
  assert.equal(comp.groundwater.isMeasured, true);
  assert.equal(comp.groundwater.depthMbgl, 9.4);
});

test('Gadchiroli derives Archaean crystalline aquifer and Surjagarh hematite iron ore', () => {
  const comp = deriveSubsurfaceComposition(makeMockProfile('gadchiroli', 1520));
  assert.equal(comp.aquifer.archetype, 'crystalline');
  assert.equal(comp.hasMajorMinerals, true);
  assert.ok(comp.minerals.some((m) => m.id === 'iron_ore'));
});

test('evaluateWaterTableY stays strictly below surface and above plinth floor across the terrain', () => {
  const profile = makeMockProfile('nagpur', 1180);
  const grid = synthesizeFallbackTerrainGrid(21.1458, 79.0882, 4, 'Nagpur', 'Nagpur', profile.terrain.value);
  const mesh = buildSolidTerrainMesh(grid, { resolution: 32, exaggeration: 2.6, worldSize: 10, baseThickness: 2.2 });
  const comp = deriveSubsurfaceComposition(profile, grid);

  for (let x = -4.5; x <= 4.5; x += 1.5) {
    for (let z = -4.5; z <= 4.5; z += 1.5) {
      const surfaceY = mesh.groundHeightAt(x, z);
      const waterY = evaluateWaterTableY(x, z, mesh, comp);
      assert.ok(waterY >= 0.25, `water table ${waterY} dropped below base floor`);
      assert.ok(waterY < surfaceY - 0.1, `water table ${waterY} poked through surface ${surfaceY}`);
    }
  }
});

test('buildCutawayTerrainGeometry cleanly removes SE corner and generates +X/+Z interior cross-section walls', () => {
  const profile = makeMockProfile('chandrapur', 1240);
  const grid = synthesizeFallbackTerrainGrid(20.0968, 79.5046, 4, 'Chandrapur', 'Chandrapur', profile.terrain.value);
  const mesh = buildSolidTerrainMesh(grid, { resolution: 32, exaggeration: 2.4, worldSize: 10, baseThickness: 2.2 });
  const cut = buildCutawayTerrainGeometry(mesh, 0.54);

  assert.ok(cut.cutTopIndices.length > 0 && cut.cutTopIndices.length < mesh.topIndices.length);
  assert.ok(cut.cutOuterWallPositions.length > 0 && cut.cutOuterWallPositions.length < mesh.wallPositions.length);
  assert.ok(cut.cutInnerWallPositions.length > 0);
  assert.equal(cut.cutInnerWallPositions.length, cut.cutInnerWallNormals.length);

  let hasPosX = false;
  let hasPosZ = false;
  for (let i = 0; i < cut.cutInnerWallNormals.length; i += 3) {
    if (cut.cutInnerWallNormals[i] > 0.5) hasPosX = true;
    if (cut.cutInnerWallNormals[i + 2] > 0.5) hasPosZ = true;
  }
  assert.ok(hasPosX && hasPosZ, 'interior cross-section walls must expose both +X and +Z faces');
});
