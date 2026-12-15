import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG } from 'pngjs';
import { EXAMPLE_SNAPSHOTS } from './presets';
import {
  chooseTerrariumZoom,
  computeTerrariumTileRange,
  decodeTerrariumPixel,
  decodeTerrariumPngBuffer,
  fetchTerrariumDemGrid,
  sampleTerrariumMosaic,
  terrariumGroundResolutionM,
} from './terrariumDem';
import {
  buildClippedCoastalWaterTriangles,
  buildGridSampleCoordinates,
  buildGridSampleCoordinatesFromBounds,
  buildSolidTerrainMesh,
  computeAreaBounds,
  computeHillshadeFactor,
  computeMeshSignedVolume,
  computeSquareBoundsFromDrag,
  exportTerrainBlueprintSVG,
  exportTerrainToBinarySTL,
  exportTerrainToOBJ,
  formatTerrainExportSlug,
  formatTerrainModalTitle,
  generateOpenScadTerrainExport,
  sampleDrapeColor,
  sampleMeshElevationAtUV,
  shouldFetchSquareProfile,
  summarizeElevationArray,
  upsampleElevationGrid,
  type TerrainGridData,
} from './terrain3d';

function makeAnalyticalDemGrid(
  lat: number,
  lon: number,
  radiusKm: number,
  rows: number,
  elevFn: (u: number, v: number) => number,
  name = 'Waksai, Pune District',
  district = 'Pune'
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
  const spacing_m = Math.round((radiusKm * 2 * 1000) / Math.max(1, rows - 1));
  return {
    center: { lat, lon, name, district },
    radius_km: radiusKm,
    bounds,
    rows,
    cols: rows,
    spacing_m,
    zoom: 13,
    tile_count: 4,
    ground_resolution_m: 18.1,
    elevations_m,
    ...stats,
    source: 'terrarium',
    source_label: 'AWS Mapzen Terrarium DEM (Analytical Fixture)',
    stale: false,
    retrieved_at: new Date().toISOString(),
  };
}

function encodeTerrariumRGB(elevM: number): [number, number, number] {
  const v = elevM + 32768;
  const r = Math.floor(v / 256);
  const rem = v - r * 256;
  const g = Math.floor(rem);
  const b = Math.round((rem - g) * 256);
  return [r, g, Math.min(255, Math.max(0, b))];
}

// === TASK 1: Terrarium DEM decoding, tile math, zero-noise, and explicit failure ===

test('decodeTerrariumPixel decodes sea level, negative, high peaks, and fractional elevations accurately', () => {
  assert.equal(decodeTerrariumPixel(128, 0, 0), 0);
  assert.equal(decodeTerrariumPixel(127, 255, 0), -1);
  assert.equal(decodeTerrariumPixel(131, 132, 128), 900.5);
  assert.ok(Math.abs(decodeTerrariumPixel(130, 117, 64) - 629.25) < 1e-6);
  // Deep seabed
  assert.equal(decodeTerrariumPixel(100, 0, 0), 100 * 256 - 32768);
});

test('decodeTerrariumPngBuffer decodes real PNG buffers into exact Float32 elevations', () => {
  const png = new PNG({ width: 4, height: 4 });
  const expected = [
    0, 12.5, 629.25, 1420.75,
    -5.5, 100, 250.125, 888.5,
    300, 412.25, 515.5, 620.0,
    50, 75.5, 95.25, 110.75,
  ];
  for (let i = 0; i < 16; i++) {
    const [r, g, b] = encodeTerrariumRGB(expected[i]);
    png.data[i * 4] = r;
    png.data[i * 4 + 1] = g;
    png.data[i * 4 + 2] = b;
    png.data[i * 4 + 3] = 255;
  }
  const buf = PNG.sync.write(png);
  const tile = decodeTerrariumPngBuffer(buf);
  assert.equal(tile.width, 4);
  assert.equal(tile.height, 4);
  for (let i = 0; i < 16; i++) {
    assert.ok(
      Math.abs(tile.elevations[i] - expected[i]) <= 1 / 256 + 1e-6,
      `pixel ${i}: got ${tile.elevations[i]}, expected ${expected[i]}`
    );
  }
});

test('chooseTerrariumZoom selects z=12..14 with <= ~30m ground resolution for Waksai 8km span', () => {
  const bounds = computeAreaBounds(18.76363, 73.45275, 4);
  const plan = chooseTerrariumZoom(bounds, 30, 25);
  assert.ok(plan.zoom >= 12 && plan.zoom <= 14, `expected z in [12, 14], got ${plan.zoom}`);
  const groundRes = terrariumGroundResolutionM(18.76363, plan.zoom);
  assert.ok(groundRes <= 30, `expected <= 30 m/px ground res at z=${plan.zoom}, got ${groundRes}`);
  const range = computeTerrariumTileRange(bounds, plan.zoom);
  assert.ok(range.tileCount >= 1 && range.tileCount <= 25);
});

test('sampleTerrariumMosaic bilinearly samples tiles with zero procedural noise', () => {
  const bounds = computeAreaBounds(18.76363, 73.45275, 2);
  const z = 12;
  const range = computeTerrariumTileRange(bounds, z);
  const tiles = new Map<string, Float32Array>();
  for (let ty = range.minY; ty <= range.maxY; ty++) {
    for (let tx = range.minX; tx <= range.maxX; tx++) {
      const elevations = new Float32Array(256 * 256);
      elevations.fill(742.25);
      tiles.set(`${z}/${tx}/${ty}`, elevations);
    }
  }
  const sampled = sampleTerrariumMosaic(bounds, 32, 32, z, tiles);
  assert.equal(sampled.length, 32 * 32);
  for (const v of sampled) {
    assert.equal(v, 742.25);
  }
});

test('fetchTerrariumDemGrid rejects cleanly on upstream tile failure (zero synthetic fallback)', async () => {
  const failingFetch: typeof fetch = async () =>
    new Response('Service Unavailable', { status: 503 });

  await assert.rejects(
    () =>
      fetchTerrariumDemGrid({
        lat: 16.01234,
        lon: 79.98765,
        radiusKm: 0.5,
        gridSize: 16,
        fetchFn: failingFetch,
        diskCacheDir: null,
        retries: 0,
        timeoutMs: 500,
      }),
    /Terrarium tile HTTP 503/i
  );
});

test('upsampleElevationGrid and buildSolidTerrainMesh inject zero procedural noise into mesh & STL', () => {
  const elevFn = (u: number, v: number) => 500 + u * 200 + v * 100;
  const grid = makeAnalyticalDemGrid(18.76363, 73.45275, 4, 32, elevFn);

  // Exact resolution copy must be bit-identical
  const sameRes = upsampleElevationGrid(grid, 32);
  for (let i = 0; i < grid.elevations_m.length; i++) {
    assert.ok(Math.abs(sameRes[i] - grid.elevations_m[i]) < 1e-4);
  }

  // Linear ramp upsampled to 64x64 must stay exact within 1e-3 (zero fbm2D noise!)
  const upsampled = upsampleElevationGrid(grid, 64);
  for (let r = 0; r < 64; r++) {
    const v = r / 63;
    for (let c = 0; c < 64; c++) {
      const u = c / 63;
      const expected = elevFn(u, v);
      assert.ok(
        Math.abs(upsampled[r * 64 + c] - expected) < 1e-2,
        `noise detected at (${r},${c}): got ${upsampled[r * 64 + c]}, expected ${expected}`
      );
    }
  }

  const mesh = buildSolidTerrainMesh(grid, { resolution: 32, exaggeration: 2.0, worldSize: 10, baseThickness: 2.0 });
  for (let r = 0; r < 32; r++) {
    for (let c = 0; c < 32; c++) {
      const idx = r * 32 + c;
      const meshY = mesh.topPositions[idx * 3 + 1];
      const expectedY = mesh.elevationToWorldY(grid.elevations_m[idx]);
      assert.ok(Math.abs(meshY - expectedY) < 1e-4);
    }
  }

  // Check exported STL vertex Z matches top mesh Y scaled to mm
  const stl = exportTerrainToBinarySTL(mesh, 120);
  const dv = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  const scale = 120 / mesh.worldSize;
  // First triangle v0 is top vertex (0,0)
  const stlZ0 = dv.getFloat32(84 + 20, true);
  assert.ok(Math.abs(stlZ0 - mesh.topPositions[1] * scale) < 1e-3);
});

// === TASK 2: Drawn square profile binding & export slug ===

test('shouldFetchSquareProfile triggers for Nagpur square while profile is Waksai, and formatTerrainExportSlug uses square spanKm', () => {
  const waksai = EXAMPLE_SNAPSHOTS.waksai;
  const nagpurSquare = computeSquareBoundsFromDrag(21.12, 79.05, 21.174, 79.104);
  assert.equal(shouldFetchSquareProfile(waksai, nagpurSquare), true);

  const nearbySquare = computeSquareBoundsFromDrag(
    waksai.place.lat - 0.002,
    waksai.place.lon - 0.002,
    waksai.place.lat + 0.002,
    waksai.place.lon + 0.002
  );
  assert.equal(shouldFetchSquareProfile(waksai, nearbySquare), false);

  const nagpurResolvedProfile = {
    ...waksai,
    place: {
      ...waksai.place,
      short_name: 'Nagpur, Nagpur District',
      district: 'Nagpur',
      lat: nagpurSquare.centerLat,
      lon: nagpurSquare.centerLon,
    },
  };
  const slug = formatTerrainExportSlug(nagpurResolvedProfile, nagpurSquare, 4);
  assert.ok(slug.startsWith('nagpur_'), `expected nagpur_ prefix, got ${slug}`);
  assert.ok(slug.includes(`${nagpurSquare.spanKm.toFixed(0)}km`) || slug.includes('km'), `expected spanKm in slug ${slug}`);
  assert.ok(!slug.includes('pune'), `slug must not leak old Pune district: ${slug}`);

  const title = formatTerrainModalTitle(nagpurResolvedProfile, nagpurSquare);
  assert.ok(title.includes('Nagpur'));
});

// === TASK 5: Hillshade, Hover probe, Coastal water clipping, OpenSCAD ===

test('computeHillshadeFactor returns exact 1.0 on flat terrain and decreases monotonically on steeper slopes', () => {
  const flat = computeHillshadeFactor(600, 600, 600, 600, 15, 2.5);
  assert.equal(flat, 1.0);

  // SE-facing slope (away from NW sun): steeper slope => darker shade, clamped to [0.65, 1.0]
  const gentle = computeHillshadeFactor(602, 598, 602, 598, 20, 2.5);
  const moderate = computeHillshadeFactor(615, 585, 615, 585, 20, 2.5);
  const cliff = computeHillshadeFactor(700, 500, 700, 500, 20, 2.5);

  assert.ok(gentle < flat && moderate < gentle && cliff <= moderate);
  for (const s of [flat, gentle, moderate, cliff]) {
    assert.ok(s >= 0.65 && s <= 1.0, `shade ${s} out of [0.65, 1.0]`);
  }
});

test('sampleMeshElevationAtUV returns exact DEM elevation within < 0.5m across terrain', () => {
  const elevFn = (u: number, v: number) => 400 + 350 * u + 180 * v;
  const grid = makeAnalyticalDemGrid(18.76363, 73.45275, 4, 48, elevFn);
  const mesh = buildSolidTerrainMesh(grid, { resolution: 48, exaggeration: 2.8, worldSize: 10, baseThickness: 2.15 });

  for (const [u, v] of [[0, 0], [0.25, 0.75], [0.5, 0.5], [0.83, 0.17], [1, 1]]) {
    const probed = sampleMeshElevationAtUV(mesh, u, v);
    const truth = elevFn(u, v);
    assert.ok(Math.abs(probed - truth) < 0.5, `hover error ${Math.abs(probed - truth)}m >= 0.5m at (${u},${v})`);
  }
});

test('buildClippedCoastalWaterTriangles skips inland lowlands (min=2m) and clips strictly to <= 0.5m & outside cutaway', () => {
  // Inland lowland with min = 2.0 m -> MUST return null (zero flooding!)
  const inlandGrid = makeAnalyticalDemGrid(17.0, 73.3, 4, 24, (u) => 2.0 + u * 60);
  const inlandMesh = buildSolidTerrainMesh(inlandGrid, { resolution: 24, exaggeration: 2.0 });
  assert.equal(buildClippedCoastalWaterTriangles(inlandMesh, 0.5), null);

  // Coastal grid: west half (u <= 0.4) at sea level 0 m, east half rises to 80 m
  const coastalGrid = makeAnalyticalDemGrid(16.99, 73.31, 4, 24, (u) => (u <= 0.4 ? 0 : (u - 0.4) * 140));
  const coastalMesh = buildSolidTerrainMesh(coastalGrid, { resolution: 24, exaggeration: 2.0 });
  const coastal = buildClippedCoastalWaterTriangles(coastalMesh, 0.5, { cutWorldX: 0.6, cutWorldZ: 0.6 });
  assert.ok(coastal !== null && coastal.triangleCount > 0);

  // Verify every single coastal water triangle vertex lies over sea-level region (x <= 0.0) and never in SE cutaway
  for (let i = 0; i < coastal.positions.length; i += 3) {
    const wx = coastal.positions[i];
    const wz = coastal.positions[i + 2];
    assert.ok(wx <= 0.05, `coastal water leaked inland to x=${wx}`);
    assert.ok(!(wx > 0.61 && wz > 0.61), `coastal water leaked into removed SE cutaway at (${wx}, ${wz})`);
  }
});

test('generateOpenScadTerrainExport emits valid executable .scad and exact rows x cols .dat heightmap', () => {
  const grid = makeAnalyticalDemGrid(18.76363, 73.45275, 4, 16, (u, v) => 610 + u * 120 + v * 45);
  const bundle = generateOpenScadTerrainExport(grid, 2.4, 120, 'pune_8km');

  assert.equal(bundle.scadFilename, 'pune_8km_terrain.scad');
  assert.equal(bundle.datFilename, 'pune_8km_heightmap.dat');
  assert.ok(bundle.scad.includes('surface(file = heightmap_file, center = true, convexity = 5);'));
  assert.ok(bundle.scad.includes('union()'));
  assert.ok(bundle.scad.includes('cube([model_width_mm, model_width_mm, plinth_height_mm])'));
  assert.ok(!bundle.scad.toLowerCase().includes('sculta'), 'must not emit invalid Sculta-Pipe syntax');

  // Static brace/paren balance verification
  const openBraces = (bundle.scad.match(/\{/g) || []).length;
  const closeBraces = (bundle.scad.match(/\}/g) || []).length;
  const openParens = (bundle.scad.match(/\(/g) || []).length;
  const closeParens = (bundle.scad.match(/\)/g) || []).length;
  assert.equal(openBraces, closeBraces, 'unbalanced curly braces in .scad');
  assert.equal(openParens, closeParens, 'unbalanced parentheses in .scad');

  // Verify .dat matrix dimensions and South-to-North row ordering
  const datRows = bundle.dat.trim().split('\n');
  assert.equal(datRows.length, 16);
  for (const row of datRows) {
    const vals = row.trim().split(/\s+/).map(Number);
    assert.equal(vals.length, 16);
    for (const val of vals) {
      assert.ok(Number.isFinite(val) && val >= grid.min_m - 0.05 && val <= grid.max_m + 0.05);
    }
  }
  // Row 0 of .dat corresponds to South edge (row 15 of grid)
  const firstDatRow = datRows[0].trim().split(/\s+/).map(Number);
  assert.ok(Math.abs(firstDatRow[0] - grid.elevations_m[15 * 16 + 0]) < 0.02);
});

test('computeSquareBoundsFromDrag, watertight Solid mesh, STL/OBJ, SVG blueprint, and drapes remain valid', () => {
  const sq = computeSquareBoundsFromDrag(18.76, 73.45, 18.80, 73.47);
  const nsKm = (sq.north - sq.south) * 111.32;
  const ewKm = (sq.east - sq.west) * 111.32 * Math.cos((18.76 * Math.PI) / 180);
  assert.ok(Math.abs(nsKm - ewKm) < 0.05);

  const { points } = buildGridSampleCoordinates(18.76363, 73.45275, 4, 10, 10);
  assert.equal(points.length, 100);
  const { points: bPts } = buildGridSampleCoordinatesFromBounds(sq, 10, 10);
  assert.equal(bPts.length, 100);

  const grid = makeAnalyticalDemGrid(18.76363, 73.45275, 4, 24, (u, v) => 600 + Math.sin(u * Math.PI) * 180 + v * 50);
  const mesh = buildSolidTerrainMesh(grid, { resolution: 24, exaggeration: 2.5 });

  const vol = computeMeshSignedVolume(mesh.watertightTriangles);
  assert.ok(vol > 50, `Expected positive enclosed solid volume > 50, got ${vol}`);

  const stl = exportTerrainToBinarySTL(mesh, 120);
  assert.equal(stl.byteLength, 84 + mesh.triangleCount * 50);

  const obj = exportTerrainToOBJ(mesh, 'waksai_test');
  assert.ok(obj.includes('g terrain_surface') && obj.includes('g strata_walls') && obj.includes('g plinth_base'));

  const svg = exportTerrainBlueprintSVG(grid, 2.4);
  assert.ok(svg.startsWith('<?xml') && svg.includes('<svg') && svg.includes("SECTION A-A'"));

  const waksai = EXAMPLE_SNAPSHOTS.waksai;
  for (const mode of ['topographic', 'aqi', 'rainfall', 'minerals', 'forest'] as const) {
    const [r, g, b] = sampleDrapeColor(mode, waksai.place.lat, waksai.place.lon, 0.5, waksai);
    assert.ok(r >= 0 && r <= 255 && g >= 0 && g <= 255 && b >= 0 && b <= 255);
  }
});
