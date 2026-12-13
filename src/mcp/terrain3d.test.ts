import assert from 'node:assert/strict';
import test from 'node:test';
import { EXAMPLE_SNAPSHOTS } from './presets';
import {
  buildGridSampleCoordinates,
  buildGridSampleCoordinatesFromBounds,
  buildSolidTerrainMesh,
  computeMeshSignedVolume,
  computeSquareBoundsFromDrag,
  exportTerrainBlueprintSVG,
  exportTerrainToBinarySTL,
  exportTerrainToOBJ,
  generateScultaPipeScript,
  sampleDrapeColor,
  synthesizeFallbackTerrainGrid,
} from './terrain3d';

test('computeSquareBoundsFromDrag produces a true equal-km square anchored at drag origin', () => {
  const sq = computeSquareBoundsFromDrag(18.76, 73.45, 18.80, 73.47);
  const nsKm = (sq.north - sq.south) * 111.32;
  const ewKm = (sq.east - sq.west) * 111.32 * Math.cos((18.76 * Math.PI) / 180);
  assert.ok(Math.abs(nsKm - ewKm) < 0.05, `Expected equal N-S (${nsKm}) and E-W (${ewKm}) km`);
  assert.ok(Math.abs(sq.south - 18.76) < 0.0001);
  assert.ok(Math.abs(sq.west - 73.45) < 0.0001);
  const { points } = buildGridSampleCoordinatesFromBounds(sq, 10, 10);
  assert.equal(points.length, 100);
  assert.equal(points[0].lat, sq.north);
  assert.equal(points[99].lon, sq.east);
});

test('buildGridSampleCoordinates produces ordered North-to-South, West-to-East grid', () => {
  const { bounds, points } = buildGridSampleCoordinates(18.76363, 73.45275, 4, 10, 10);
  assert.equal(points.length, 100);
  assert.ok(bounds.north > bounds.south);
  assert.ok(bounds.east > bounds.west);
  // First point is NW corner, last point is SE corner
  assert.equal(points[0].lat, bounds.north);
  assert.equal(points[0].lon, bounds.west);
  assert.equal(points[99].lat, bounds.south);
  assert.equal(points[99].lon, bounds.east);
});

test('buildSolidTerrainMesh produces watertight manifold solid with positive signed volume', () => {
  const waksai = GOLDEN_PRESETS.waksai;
  const grid = synthesizeFallbackTerrainGrid(
    waksai.place.lat,
    waksai.place.lon,
    4,
    waksai.place.short_name,
    waksai.place.district,
    waksai.terrain.value
  );

  assert.equal(grid.elevations_m.length, 100);
  assert.ok(grid.relief_m > 10, 'Fallback terrain must have meaningful non-flat relief');

  const mesh = buildSolidTerrainMesh(grid, { resolution: 24, exaggeration: 2.5 });
  const expectedTopTris = 23 * 23 * 2;
  const expectedWallTris = 23 * 4 * 2;
  const expectedBotTris = 23 * 4;
  assert.equal(mesh.triangleCount, expectedTopTris + expectedWallTris + expectedBotTris);
  assert.equal(mesh.watertightTriangles.length, mesh.triangleCount * 9);

  // Positive signed volume proves consistent outward CCW normals on top, all 4 walls, and bottom cap
  const vol = computeMeshSignedVolume(mesh.watertightTriangles);
  assert.ok(vol > 50, `Expected positive enclosed solid volume > 50, got ${vol}`);

  // groundHeightAt stays strictly within [baseThickness, baseThickness + targetReliefY + epsilon]
  const centerY = mesh.groundHeightAt(0, 0);
  assert.ok(centerY >= mesh.baseThickness - 1e-4);
  assert.ok(centerY <= mesh.baseThickness + mesh.targetReliefY + 1e-4);
});

test('Binary STL and OBJ exporters produce valid CAD outputs', () => {
  const waksai = GOLDEN_PRESETS.waksai;
  const grid = synthesizeFallbackTerrainGrid(
    waksai.place.lat,
    waksai.place.lon,
    4,
    waksai.place.short_name,
    waksai.place.district,
    waksai.terrain.value
  );
  const mesh = buildSolidTerrainMesh(grid, { resolution: 16, exaggeration: 2.0 });

  const stl = exportTerrainToBinarySTL(mesh, 120);
  assert.equal(stl.byteLength, 84 + mesh.triangleCount * 50);
  const dv = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  assert.equal(dv.getUint32(80, true), mesh.triangleCount);

  const obj = exportTerrainToOBJ(mesh, 'waksai_test');
  assert.ok(obj.includes('g terrain_surface'));
  assert.ok(obj.includes('g strata_walls'));
  assert.ok(obj.includes('g plinth_base'));
  assert.ok(obj.includes('f '));
});

test('SVG blueprint and Sculta-Pipe script contain real coordinates and metrics', () => {
  const waksai = GOLDEN_PRESETS.waksai;
  const grid = synthesizeFallbackTerrainGrid(
    waksai.place.lat,
    waksai.place.lon,
    4,
    waksai.place.short_name,
    waksai.place.district,
    waksai.terrain.value
  );

  const svg = exportTerrainBlueprintSVG(grid, 2.4);
  assert.ok(svg.startsWith('<?xml'));
  assert.ok(svg.includes('<svg'));
  assert.ok(svg.includes('Waksai'));
  assert.ok(svg.includes("SECTION A-A'"));
  assert.ok(svg.includes("SECTION B-B'"));

  const pipe = generateScultaPipeScript(grid, 2.4, 'topographic');
  assert.ok(pipe.includes('plinth = box(120, 120'));
  assert.ok(pipe.includes('sculta export'));

  // Overlay drape colors return valid RGB triples
  for (const mode of ['topographic', 'aqi', 'rainfall', 'minerals', 'forest'] as const) {
    const [r, g, b] = sampleDrapeColor(mode, waksai.place.lat, waksai.place.lon, 0.5, waksai);
    assert.ok(r >= 0 && r <= 255 && g >= 0 && g <= 255 && b >= 0 && b <= 255);
  }
});
