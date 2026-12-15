import assert from 'node:assert/strict';
import test from 'node:test';
import type { AreaProfile } from '../types/geo';
import { classifyDistrictAquifer } from './data/aquiferClass';
import { MH_DISTRICTS } from './data/mhDistricts';
import { MH_MINERALS_36 } from './data/mhMinerals';
import { MH_SOIL_BY_DISTRICT } from './data/mhSoilByDistrict';
import {
  BEACON_OUTER_RADIUS,
  buildCutawayTerrainGeometry,
  buildExportGeometryForMode,
  computePiezometerPosition,
  computeSafeCutFraction,
  deriveSubsurfaceComposition,
  doesMineralFootprintIntersectBounds,
  evaluateWaterTableY,
  mineralWorldY,
} from './subsurface3d';
import {
  buildSolidTerrainMesh,
  computeAreaBounds,
  computeMeshSignedVolume,
  exportGroupsToOBJ,
  exportTrianglesToBinarySTL,
  summarizeElevationArray,
  type TerrainGridData,
} from './terrain3d';

function makeAnalyticalGrid(
  lat: number,
  lon: number,
  radiusKm: number,
  rows: number,
  elevFn: (u: number, v: number) => number,
  name: string,
  district: string
): TerrainGridData {
  const bounds = computeAreaBounds(lat, lon, radiusKm);
  const elevations_m: number[] = [];
  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1);
    for (let c = 0; c < rows; c++) {
      const u = c / (rows - 1);
      elevations_m.push(Math.round(elevFn(u, v) * 100) / 100);
    }
  }
  const stats = summarizeElevationArray(elevations_m);
  return {
    center: { lat, lon, name, district },
    radius_km: radiusKm,
    bounds,
    rows,
    cols: rows,
    spacing_m: Math.round((radiusKm * 2 * 1000) / Math.max(1, rows - 1)),
    zoom: 13,
    tile_count: 4,
    elevations_m,
    ...stats,
    source: 'terrarium',
    stale: false,
    retrieved_at: new Date().toISOString(),
  };
}

function makeMockProfile(
  districtId: string,
  annualRainMm: number,
  measuredMbgl: number | null = null
): AreaProfile {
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

// === TASK 4: Honest vertical scale & never fabricating unmeasured groundwater depths ===

test('Unmeasured groundwater sets depthMbgl=null and explicit schematic label (never fabricates numbers)', () => {
  const comp = deriveSubsurfaceComposition(makeMockProfile('pune', 1100, null));
  assert.equal(comp.isSchematicSubsurface, true);
  assert.ok(comp.verticalScaleLabel.includes('Not to Vertical Scale'));
  assert.equal(comp.groundwater.isMeasured, false);
  assert.equal(comp.groundwater.depthMbgl, null);
  assert.equal(comp.groundwater.label, 'Depth: not measured (schematic)');
});

test('Measured groundwater telemetry preserves exact depthMbgl and measured label', () => {
  const comp = deriveSubsurfaceComposition(makeMockProfile('akola', 780, 9.4));
  assert.equal(comp.aquifer.archetype, 'alluvial');
  assert.equal(comp.groundwater.isSalineBelt, true);
  assert.equal(comp.groundwater.isMeasured, true);
  assert.equal(comp.groundwater.depthMbgl, 9.4);
  assert.equal(comp.groundwater.label, '9.4 m bgl (measured)');
});

// === TASK 3.1: Shared mineralWorldY + real MH_MINERAL_DEPOSITS bounds filtering ===

test('mineralWorldY provides unified single-source depth parity for Chandrapur Coal, Limestone, Iron Ore', () => {
  const comp = deriveSubsurfaceComposition(makeMockProfile('chandrapur', 1240));
  assert.equal(comp.aquifer.archetype, 'gondwana_sedimentary');
  assert.equal(comp.hasMajorMinerals, true);
  const ids = comp.minerals.map((m) => m.id);
  assert.ok(ids.includes('coal') && ids.includes('iron_ore') && ids.includes('limestone'));

  const baseThickness = 2.15;
  for (const spec of comp.minerals) {
    const y = mineralWorldY(spec, baseThickness);
    const expected = Math.max(0.28, Math.min(baseThickness - 0.18, baseThickness * (1 - spec.depthFrac)));
    assert.ok(Math.abs(y - expected) < 1e-6);
    assert.ok(y >= 0.28 && y <= baseThickness - 0.18);
  }
});

test('Mineral formations filter against real MH_MINERAL_DEPOSITS footprints when grid.bounds is provided', () => {
  const chandrapurProfile = makeMockProfile('chandrapur', 1240);

  // Ballarpur–Chandrapur coalfield square (19.85, 79.35) -> intersects Coal & Limestone, NOT Lohara Iron Ore (20.38, 79.72)
  const ballarpurGrid = makeAnalyticalGrid(
    19.85,
    79.35,
    4,
    24,
    (u) => 200 + u * 25,
    'Ballarpur',
    'Chandrapur'
  );
  assert.equal(doesMineralFootprintIntersectBounds('coal', ballarpurGrid.bounds), true);
  assert.equal(doesMineralFootprintIntersectBounds('iron_ore', ballarpurGrid.bounds), false);

  const compBallarpur = deriveSubsurfaceComposition(chandrapurProfile, ballarpurGrid);
  assert.equal(compBallarpur.hasMajorMinerals, true);
  assert.ok(compBallarpur.minerals.some((m) => m.id === 'coal'));
  assert.ok(!compBallarpur.minerals.some((m) => m.id === 'iron_ore'));

  // Square far from any mapped deposit in Ratnagiri falls back honestly to host rock
  const ratnagiriProfile = makeMockProfile('ratnagiri', 3200);
  const ratnagiriCityGrid = makeAnalyticalGrid(
    16.9902,
    73.312,
    4,
    24,
    (u) => 40 + u * 80,
    'Ratnagiri',
    'Ratnagiri'
  );
  const compRatnagiri = deriveSubsurfaceComposition(ratnagiriProfile, ratnagiriCityGrid);
  assert.equal(compRatnagiri.hasMajorMinerals, false);
  assert.ok(compRatnagiri.minerals.some((m) => m.id === 'deccan_basalt'));
});

// === TASK 3.2: Deterministic zero-noise water table ===

test('evaluateWaterTableY is deterministic (zero fbm2D noise) and strictly below surface / above floor', () => {
  const profile = makeMockProfile('nagpur', 1180);
  // Completely flat DEM -> water table must be 100% constant across all (x, z)
  const flatGrid = makeAnalyticalGrid(21.1458, 79.0882, 4, 24, () => 310, 'Nagpur Flat', 'Nagpur');
  const flatMesh = buildSolidTerrainMesh(flatGrid, { resolution: 24, exaggeration: 2.0, worldSize: 10, baseThickness: 2.15 });
  const flatComp = deriveSubsurfaceComposition(profile, flatGrid);
  const refY = evaluateWaterTableY(0, 0, flatMesh, flatComp);
  for (let x = -4; x <= 4; x += 2) {
    for (let z = -4; z <= 4; z += 2) {
      assert.ok(
        Math.abs(evaluateWaterTableY(x, z, flatMesh, flatComp) - refY) < 1e-6,
        'flat DEM must produce flat water table with zero fbm2D noise'
      );
    }
  }

  // Sloped DEM -> water table stays strictly below surface & above plinth floor
  const slopedGrid = makeAnalyticalGrid(21.1458, 79.0882, 4, 24, (u, v) => 280 + u * 160 + v * 90, 'Nagpur Slope', 'Nagpur');
  const slopedMesh = buildSolidTerrainMesh(slopedGrid, { resolution: 24, exaggeration: 2.6, worldSize: 10, baseThickness: 2.15 });
  const slopedComp = deriveSubsurfaceComposition(profile, slopedGrid);
  for (let x = -4.5; x <= 4.5; x += 1.5) {
    for (let z = -4.5; z <= 4.5; z += 1.5) {
      const surfaceY = slopedMesh.groundHeightAt(x, z);
      const waterY = evaluateWaterTableY(x, z, slopedMesh, slopedComp);
      assert.ok(waterY >= 0.25);
      assert.ok(waterY <= surfaceY - 0.14 + 1e-6);
    }
  }
});

// === TASK 3.3, 3.4, 3.5: Piezometer in solid rock, beacon-safe cutaway >= 0.56, L-shaped bottom cap ===

test('Cutaway guarantees beacon clearance (>= 0.56), piezometer in solid rock, and non-overlapping L-shaped bottom cap', () => {
  const profile = makeMockProfile('chandrapur', 1240);
  const grid = makeAnalyticalGrid(19.96, 79.3, 4, 48, (u, v) => 190 + u * 65 + v * 40, 'Chandrapur', 'Chandrapur');
  const mesh = buildSolidTerrainMesh(grid, { resolution: 48, exaggeration: 2.4, worldSize: 10, baseThickness: 2.15 });
  const comp = deriveSubsurfaceComposition(profile, grid);

  for (const res of [16, 48, 96]) {
    const safeFrac = computeSafeCutFraction(10, res);
    assert.ok(safeFrac >= 0.56, `safeCutFraction ${safeFrac} < 0.56 for res=${res}`);
  }

  const cut = buildCutawayTerrainGeometry(mesh);
  // Task 3.4: Beacon sits at (0,0) with outer radius 0.272 -> cut corner must be strictly beyond radius + margin
  assert.ok(cut.cutWorldX >= BEACON_OUTER_RADIUS + 0.05, `cutWorldX=${cut.cutWorldX} risks beacon overhang`);
  assert.ok(cut.cutWorldZ >= BEACON_OUTER_RADIUS + 0.05, `cutWorldZ=${cut.cutWorldZ} risks beacon overhang`);

  // Task 3.3: Piezometer lies strictly inside intact solid rock (x < cutWorldX && z < cutWorldZ)
  const piezo = computePiezometerPosition(mesh, comp, cut.cutWorldX, cut.cutWorldZ, 'cutaway');
  assert.ok(piezo.x < cut.cutWorldX, `piezometer x=${piezo.x} is not inside solid rock (< ${cut.cutWorldX})`);
  assert.ok(piezo.z < cut.cutWorldZ, `piezometer z=${piezo.z} is not inside solid rock (< ${cut.cutWorldZ})`);
  assert.ok(Math.abs(piezo.surfaceY - mesh.groundHeightAt(piezo.x, piezo.z)) < 1e-6);

  // Task 3.5: L-shaped bottom cap has ZERO vertices inside the removed SE cavity (x > cutWorldX && z > cutWorldZ)
  assert.ok(cut.cutBottomPositions.length > 0);
  for (let i = 0; i < cut.cutBottomPositions.length; i += 3) {
    const bx = cut.cutBottomPositions[i];
    const by = cut.cutBottomPositions[i + 1];
    const bz = cut.cutBottomPositions[i + 2];
    assert.equal(by, 0);
    assert.ok(
      !(bx > cut.cutWorldX + 1e-4 && bz > cut.cutWorldZ + 1e-4),
      `L-shaped bottom cap leaked into SE cavity at (${bx}, ${bz}) > (${cut.cutWorldX}, ${cut.cutWorldZ})`
    );
  }
});

// === TASK 3.6: Mode-aware watertight STL/OBJ exports for Solid, Cutaway, and Exploded ===

test('Mode-aware STL and OBJ exports produce valid watertight manifolds for Solid, Cutaway, and Exploded modes', () => {
  const grid = makeAnalyticalGrid(18.76, 73.45, 4, 24, (u, v) => 610 + u * 140 + v * 70, 'Waksai', 'Pune');
  const mesh = buildSolidTerrainMesh(grid, { resolution: 24, exaggeration: 2.4, worldSize: 10, baseThickness: 2.15 });

  const solidExp = buildExportGeometryForMode(mesh, 'solid');
  const cutExp = buildExportGeometryForMode(mesh, 'cutaway');
  const explodedExp = buildExportGeometryForMode(mesh, 'exploded');

  const solidVol = computeMeshSignedVolume(solidExp.triangles);
  const cutVol = computeMeshSignedVolume(cutExp.triangles);
  const explodedVol = computeMeshSignedVolume(explodedExp.triangles);

  assert.ok(solidVol > 100, `solid volume ${solidVol} must be positive`);
  assert.ok(cutVol > 60 && cutVol < solidVol * 0.9, `cutaway volume ${cutVol} must be watertight & smaller than solid ${solidVol}`);
  assert.ok(explodedVol > 50, `exploded plates volume ${explodedVol} must be positive`);

  for (const exp of [solidExp, cutExp, explodedExp]) {
    const stl = exportTrianglesToBinarySTL(exp.triangles, mesh.worldSize, 120);
    assert.equal(stl.byteLength, 84 + exp.triangleCount * 50);
    const dv = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
    assert.equal(dv.getUint32(80, true), exp.triangleCount);

    // Check sampled triangle normals are unit vectors
    for (let t = 0; t < Math.min(20, exp.triangleCount); t++) {
      const off = 84 + t * 50;
      const nx = dv.getFloat32(off, true);
      const ny = dv.getFloat32(off + 4, true);
      const nz = dv.getFloat32(off + 8, true);
      const len = Math.hypot(nx, ny, nz);
      assert.ok(Math.abs(len - 1) < 1e-3, `non-unit STL normal length ${len} in mode ${exp.mode}`);
    }

    const obj = exportGroupsToOBJ(exp.groups, `test_${exp.mode}`);
    assert.ok(obj.includes('o test_') && obj.includes('f '));
  }
});

test('2D classifyDistrictAquifer and 3D deriveSubsurfaceComposition agree across all 36 Maharashtra districts', () => {
  assert.equal(MH_DISTRICTS.length, 36);
  for (const dist of MH_DISTRICTS) {
    const cls2d = classifyDistrictAquifer(dist.aquifer, dist.agro_zone);
    const comp3d = deriveSubsurfaceComposition(makeMockProfile(dist.id, 1000));
    assert.equal(comp3d.aquifer.archetype, cls2d.archetype);
    assert.equal(comp3d.groundwater.isSalineBelt, cls2d.isSalineBelt);
  }
});
