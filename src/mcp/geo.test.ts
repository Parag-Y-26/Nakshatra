import assert from 'node:assert/strict';
import test from 'node:test';
import { geocodeMaharashtra } from './clients';
import { MH_DISTRICTS } from './data/mhDistricts';
import { MAHARASHTRA_POLYGON } from './data/mhGeoAtlas';
import {
  aspectToCardinal,
  buildFivePointStencil,
  computeBoundingBox,
  computeSlopeAndAspect,
  findNearestDistrict,
  haversineKm,
  isPointInMaharashtra,
  isWithinMaharashtraBounds,
  matchDistrictByName,
  MH_BOUNDARY_METADATA,
  MH_DISTRICT_BOUNDARIES,
  parsePlaceOrCoords,
  pointInPolygon,
  pointInRing,
  resolveDistrict,
  resolveDistrictByPoint,
  type DistrictGeometry,
} from './geo';
import {
  buildCropsLayer,
  buildGroundwaterLayer,
  buildMineralsLayer,
  buildSoilLayer,
  resolvePlace,
} from './layers';

test('MH_DISTRICTS and MH_DISTRICT_BOUNDARIES contain all 36 official Maharashtra districts with metadata', () => {
  assert.equal(MH_DISTRICTS.length, 36);
  assert.equal(MH_DISTRICT_BOUNDARIES.length, 36);
  assert.equal(MH_BOUNDARY_METADATA.district_count, 36);
  assert.ok(MH_BOUNDARY_METADATA.source.includes('geoBoundaries'));
  assert.ok(MH_BOUNDARY_METADATA.license.length > 0);
  assert.ok(MH_BOUNDARY_METADATA.retrieved_at.length > 0);

  const ids = new Set(MH_DISTRICTS.map((d) => d.id));
  const boundaryIds = new Set(MH_DISTRICT_BOUNDARIES.map((b) => b.id));
  assert.equal(ids.size, 36);
  assert.equal(boundaryIds.size, 36);
  for (const required of ['palghar', 'ahilyanagar', 'chhatrapati_sambhajinagar', 'dharashiv']) {
    assert.ok(ids.has(required), `Missing ${required} in MH_DISTRICTS`);
    assert.ok(boundaryIds.has(required), `Missing ${required} in MH_DISTRICT_BOUNDARIES`);
  }
});

test('pointInPolygon supports MultiPolygon geometries with interior holes', () => {
  const geom: DistrictGeometry = {
    type: 'MultiPolygon',
    coordinates: [
      [
        // Outer square [0..10, 0..10]
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        // Interior hole [3..7, 3..7]
        [
          [3, 3],
          [7, 3],
          [7, 7],
          [3, 7],
          [3, 3],
        ],
      ],
      [
        // Separate island [20..24, 20..24]
        [
          [20, 20],
          [24, 20],
          [24, 24],
          [20, 24],
          [20, 20],
        ],
      ],
    ],
  };

  assert.equal(pointInPolygon(1, 1, geom), true, 'inside outer ring outside hole');
  assert.equal(pointInPolygon(5, 5, geom), false, 'inside interior hole must be false');
  assert.equal(pointInPolygon(22, 22, geom), true, 'inside second MultiPolygon island');
  assert.equal(pointInPolygon(15, 15, geom), false, 'outside all rings');
});

test('resolveDistrict accurately resolves all required regression points and 36+ towns across every Maharashtra district', () => {
  // Coordinates verified against OpenStreetMap / Census of India Local Government Directory (LGD)
  // covering all 6 Maharashtra administrative divisions (Konkan, Pune, Nashik, Chhatrapati Sambhajinagar, Amravati, Nagpur).
  const cases: Array<[string, number, number, string]> = [
    // Phase 1 required regression points (previously misclassified by centroid-Voronoi)
    ['Waksai (Nominatim)', 18.76363, 73.45275, 'pune'],
    ['Waksai (prompt)', 18.7889, 73.471, 'pune'],
    ['Lonavala', 18.7546, 73.4062, 'pune'],
    ['Khandala', 18.7586, 73.3749, 'pune'],
    ['Bhimashankar', 19.072, 73.5358, 'pune'],
    ['Baramati', 18.1517, 74.5768, 'pune'],
    ['Panvel', 18.9894, 73.1175, 'raigad'],
    ['Malegaon', 20.5579, 74.5287, 'nashik'],
    ['Shirdi', 19.7668, 74.476, 'ahilyanagar'],
    ['Sangamner', 19.5678, 74.2115, 'ahilyanagar'],
    ['Sironcha', 18.8428, 79.9693, 'gadchiroli'],
    ['Alibag', 18.6414, 72.8722, 'raigad'],
    ['Dahanu coast', 19.969, 72.728, 'palghar'],
    ['Salekasa', 21.31, 80.5, 'gondia'],
    ['Totladoh Dam', 21.66, 79.23, 'nagpur'],
    // Original 22 ground-truth towns
    ['Pimpri-Chinchwad', 18.6279, 73.8009, 'pune'],
    ['Vashi (Navi Mumbai)', 19.0771, 72.9986, 'thane'],
    ['Ichalkaranji', 16.691, 74.46, 'kolhapur'],
    ['Chiplun', 17.53, 73.517, 'ratnagiri'],
    ['Ratnagiri city', 16.9902, 73.312, 'ratnagiri'],
    ['Chandrapur city', 19.9615, 79.2961, 'chandrapur'],
    ['Ballarpur', 19.853, 79.351, 'chandrapur'],
    ['Mahabaleshwar', 17.9237, 73.6586, 'satara'],
    ['Bhusawal', 21.045, 75.787, 'jalgaon'],
    ['Akkalkot', 17.524, 76.204, 'solapur'],
    ['Pandharpur', 17.6792, 75.332, 'solapur'],
    ['Kalyan', 19.2437, 73.1355, 'thane'],
    ['Khopoli', 18.785, 73.345, 'raigad'],
    ['Gondia-Tirora', 21.4, 79.95, 'gondia'],
    ['Ghatanji', 20.137, 78.32, 'yavatmal'],
    // 25+ additional verified towns spanning all remaining districts
    ['Colaba (Mumbai City)', 18.9067, 72.8147, 'mumbai_city'],
    ['Andheri (Mumbai Suburban)', 19.1136, 72.8697, 'mumbai_suburban'],
    ['Vasai', 19.3919, 72.8397, 'palghar'],
    ['Dapoli', 17.7565, 73.1869, 'ratnagiri'],
    ['Kankavli', 16.2654, 73.7024, 'sindhudurg'],
    ['Karad', 17.2894, 74.1818, 'satara'],
    ['Miraj', 16.8222, 74.6509, 'sangli'],
    ['Panhala', 16.8114, 74.1078, 'kolhapur'],
    ['Barshi', 18.2347, 75.6939, 'solapur'],
    ['Igatpuri', 19.6967, 73.5626, 'nashik'],
    ['Shirpur', 21.3489, 74.8803, 'dhule'],
    ['Shahada', 21.5457, 74.4706, 'nandurbar'],
    ['Amalner', 21.0402, 75.0604, 'jalgaon'],
    ['Kopargaon', 19.8825, 74.4789, 'ahilyanagar'],
    ['Paithan', 19.4804, 75.3854, 'chhatrapati_sambhajinagar'],
    ['Partur', 19.5918, 76.2121, 'jalna'],
    ['Ambajogai', 18.7336, 76.386, 'beed'],
    ['Udgir', 18.3943, 77.1126, 'latur'],
    ['Tuljapur', 18.0124, 76.0706, 'dharashiv'],
    ['Deglur', 18.5499, 77.5764, 'nanded'],
    ['Jintur', 19.6164, 76.6881, 'parbhani'],
    ['Kalamnuri', 19.6754, 77.3267, 'hingoli'],
    ['Murtijapur', 20.7311, 77.3611, 'akola'],
    ['Khamgaon', 20.7082, 76.5665, 'buldhana'],
    ['Karanja Lad', 20.4832, 77.4867, 'washim'],
    ['Achalpur', 21.2572, 77.5086, 'amravati'],
    ['Pusad', 19.9104, 77.5686, 'yavatmal'],
    ['Hinganghat', 20.5506, 78.8411, 'wardha'],
    ['Ramtek', 21.3944, 79.3266, 'nagpur'],
    ['Tumsar', 21.3834, 79.7405, 'bhandara'],
    ['Warora', 20.2286, 79.0022, 'chandrapur'],
    ['Aheri', 19.4128, 80.0056, 'gadchiroli'],
  ];

  for (const [label, lat, lon, expectedId] of cases) {
    const resolved = resolveDistrict(lat, lon);
    assert.ok(resolved, `Expected ${label} (${lat}, ${lon}) to resolve inside Maharashtra`);
    assert.equal(
      resolved.district.id,
      expectedId,
      `${label} (${lat}, ${lon}): expected ${expectedId}, got ${resolved.district.id}`
    );
    assert.equal(resolveDistrictByPoint(lat, lon)?.district.id, expectedId);
  }

  // Totladoh Dam sits ~0.36 km outside the simplified Nagpur border and resolves via nearest_edge (not centroid)
  const totladoh = resolveDistrict(21.66, 79.23);
  assert.ok(totladoh);
  assert.equal(totladoh.district.id, 'nagpur');
  assert.equal(totladoh.method, 'nearest_edge');
  assert.ok(totladoh.distance_km <= 0.75);
});

test('resolveDistrict uses nearest-edge fallback for nearshore Konkan coastal features and returns null offshore', () => {
  // Gateway of India (edge of Mumbai City peninsula)
  const gateway = resolveDistrict(18.922, 72.8347);
  assert.ok(gateway);
  assert.equal(gateway.district.id, 'mumbai_city');

  // ~1.3 km west of Mumbai City coast in Arabian Sea (within 15 km coastal snap)
  const offshoreMumbai = resolveDistrict(18.922, 72.785);
  assert.ok(offshoreMumbai);
  assert.equal(offshoreMumbai.district.id, 'mumbai_city');
  assert.equal(offshoreMumbai.method, 'nearest_edge');
  assert.ok(offshoreMumbai.distance_km > 0 && offshoreMumbai.distance_km <= 15);

  // Sindhudurg Fort island (~1 km west of Malvan coast)
  const sindhudurgFort = resolveDistrict(16.042, 73.459);
  assert.ok(sindhudurgFort);
  assert.equal(sindhudurgFort.district.id, 'sindhudurg');

  // Far offshore Arabian Sea points must return null
  assert.equal(resolveDistrict(18.0, 71.0), null);
  assert.equal(resolveDistrict(18.6, 72.3), null);
  assert.equal(resolveDistrict(19.0, 72.0), null);
});

test('isPointInMaharashtra and MAHARASHTRA_POLYGON agree on required INSIDE and OUTSIDE boundary checks', () => {
  const insideRequired: Array<[string, number, number]> = [
    ['Alibag', 18.6414, 72.8722],
    ['Dahanu coast', 19.969, 72.728],
    ['Salekasa', 21.31, 80.5],
    ['Totladoh Dam', 21.66, 79.23],
  ];
  for (const [name, lat, lon] of insideRequired) {
    assert.equal(isPointInMaharashtra(lat, lon), true, `${name} must be inside isPointInMaharashtra`);
    assert.equal(
      pointInRing(lon, lat, MAHARASHTRA_POLYGON),
      true,
      `${name} must be inside MAHARASHTRA_POLYGON visual outline`
    );
  }

  const outside: Array<[string, number, number]> = [
    ['Hyderabad', 17.385, 78.487],
    ['Surat', 21.1702, 72.8311],
    ['Belagavi', 15.8497, 74.4977],
    ['Kalaburagi', 17.3297, 76.8343],
    ['Bidar', 17.913, 77.52],
    ['Raichur', 16.2, 77.35],
    ['Vapi', 20.37, 72.91],
    ['Silvassa', 20.27, 73.02],
    ['Burhanpur', 21.31, 76.23],
    ['Adilabad', 19.664, 78.532],
    ['Nipani', 16.4, 74.38],
    ['Panaji (Goa)', 15.4909, 73.8278],
    ['Arabian Sea', 18.0, 71.0],
  ];

  for (const [name, lat, lon] of outside) {
    assert.equal(isPointInMaharashtra(lat, lon), false, `${name} (${lat}, ${lon}) must be outside Maharashtra`);
    assert.equal(isWithinMaharashtraBounds(lat, lon), false);
    assert.equal(resolveDistrict(lat, lon), null, `${name} must return null from resolveDistrict`);
    assert.equal(
      pointInRing(lon, lat, MAHARASHTRA_POLYGON),
      false,
      `${name} must be outside MAHARASHTRA_POLYGON visual outline`
    );
  }
});

test('isPointInMaharashtra accepts border-edge towns inside Maharashtra', () => {
  // Note: 21.52, 74.02 lies ~4 km south of Akkalkuwa inside Kukarmunda Taluka, Tapi, Gujarat
  // per both OpenStreetMap and geoBoundaries/LGD; real Akkalkuwa town is at 21.563, 74.023 (Nandurbar).
  const inside: Array<[string, number, number, string]> = [
    ['Sironcha', 18.84, 79.97, 'gadchiroli'],
    ['Bhamragad', 19.45, 80.4, 'gadchiroli'],
    ['Akkalkuwa (Nandurbar)', 21.563, 74.023, 'nandurbar'],
    ['Sawantwadi', 15.9, 73.82, 'sindhudurg'],
    ['Chandgad', 15.95, 74.2, 'kolhapur'],
    ['Dahanu', 19.97, 72.73, 'palghar'],
  ];

  for (const [name, lat, lon, expectedId] of inside) {
    assert.equal(isPointInMaharashtra(lat, lon), true, `${name} (${lat}, ${lon}) must be inside Maharashtra`);
    assert.equal(resolveDistrict(lat, lon)?.district.id, expectedId);
  }
});

test('resolveDistrict performance: 10,000 random lookups across Maharashtra bbox complete under 500 ms', () => {
  // Deterministic PRNG (Mulberry32) so benchmark is repeatable
  let seed = 0x5f3759df;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const count = 10_000;
  const lats = new Float64Array(count);
  const lons = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    lats[i] = 15.5 + rand() * (22.2 - 15.5);
    lons[i] = 72.5 + rand() * (81.0 - 72.5);
  }

  let hits = 0;
  const t0 = performance.now();
  for (let i = 0; i < count; i++) {
    if (resolveDistrict(lats[i], lons[i]) !== null) hits++;
  }
  const elapsedMs = performance.now() - t0;

  assert.ok(hits > 3000 && hits < 8000, `Unexpected hit ratio across MH bbox: ${hits}/${count}`);
  assert.ok(
    elapsedMs < 500,
    `Expected 10,000 resolveDistrict lookups under 500 ms, took ${elapsedMs.toFixed(1)} ms`
  );
});

test('matchDistrictByName uses exact & word-boundary matching and never maps Navi Mumbai to Mumbai City', () => {
  assert.equal(matchDistrictByName('Navi Mumbai, Thane District, Maharashtra')?.id, 'thane');
  assert.equal(matchDistrictByName('Kharghar, Navi Mumbai, Raigad')?.id, 'raigad');
  assert.equal(matchDistrictByName('Navi Mumbai'), null);
  assert.equal(matchDistrictByName('Ahmednagar District')?.id, 'ahilyanagar');
  assert.equal(matchDistrictByName('Aurangabad')?.id, 'chhatrapati_sambhajinagar');
  assert.equal(matchDistrictByName('Osmanabad')?.id, 'dharashiv');
  assert.equal(matchDistrictByName('Mumbai Suburban')?.id, 'mumbai_suburban');
  assert.equal(matchDistrictByName('Chandrapur')?.division, 'Nagpur');
});

test('parsePlaceOrCoords parses coordinates, Maharashtra-only PIN prefixes, and rejects Goa/MP PINs', () => {
  assert.deepEqual(parsePlaceOrCoords('18.76363, 73.45275'), {
    kind: 'coords',
    lat: 18.76363,
    lon: 73.45275,
  });
  assert.deepEqual(parsePlaceOrCoords('410405'), { kind: 'pin', pin: '410405' });
  assert.deepEqual(parsePlaceOrCoords('400001'), { kind: 'pin', pin: '400001' });
  assert.deepEqual(parsePlaceOrCoords('442401'), { kind: 'pin', pin: '442401' });
  // Goa (403xxx) and MP (452xxx) must NOT be treated as Maharashtra PINs
  assert.deepEqual(parsePlaceOrCoords('403001'), { kind: 'place', query: '403001' });
  assert.deepEqual(parsePlaceOrCoords('452001'), { kind: 'place', query: '452001' });
  assert.deepEqual(parsePlaceOrCoords('Waksai, Maharashtra'), {
    kind: 'place',
    query: 'Waksai, Maharashtra',
  });
});

test('MH_DISTRICTS separates polygon centroids from headquarters coordinates', () => {
  const chandrapur = MH_DISTRICTS.find((d) => d.id === 'chandrapur')!;
  assert.equal(chandrapur.headquarters_lat, 19.9615);
  assert.equal(chandrapur.headquarters_lon, 79.2961);
  assert.ok(
    haversineKm(
      chandrapur.headquarters_lat,
      chandrapur.headquarters_lon,
      chandrapur.centroid_lat,
      chandrapur.centroid_lon
    ) > 10,
    'Chandrapur HQ and polygon centroid must be distinct'
  );

  const ratnagiri = MH_DISTRICTS.find((d) => d.id === 'ratnagiri')!;
  assert.equal(ratnagiri.headquarters_lat, 16.9902);
  assert.equal(ratnagiri.headquarters_lon, 73.312);

  for (const d of MH_DISTRICTS) {
    assert.equal(
      isPointInMaharashtra(d.headquarters_lat, d.headquarters_lon),
      true,
      `Headquarters for ${d.id} must lie inside Maharashtra`
    );
  }
});

test('findNearestDistrict is explicitly labelled as nearest_centroid fallback', () => {
  const near = findNearestDistrict(19.9615, 79.2961);
  assert.equal(near.method, 'nearest_centroid');
  assert.equal(near.district.id, 'chandrapur');
});

test('Out-of-Maharashtra coordinates return low confidence, warnings, and never assign a Maharashtra district', async () => {
  const geo = await geocodeMaharashtra('17.385, 78.487'); // Hyderabad
  assert.equal(geo.candidates.length, 1);
  const place = geo.candidates[0];
  assert.equal(place.confidence, 'low');
  assert.equal(place.district, 'Outside Maharashtra');
  assert.equal(place.display_name.toLowerCase().includes('near '), false);
  assert.ok(geo.warnings.length > 0);

  const gw = buildGroundwaterLayer(place);
  assert.equal(gw.status, 'no_data');
  assert.equal(gw.value, null);
  assert.equal(gw.provenance.confidence, 'low');
  assert.ok(gw.warnings.length > 0);

  const min = buildMineralsLayer(place);
  assert.equal(min.status, 'no_data');
  assert.equal(min.value, null);
  assert.equal(min.provenance.confidence, 'low');

  const soilNbss = await buildSoilLayer(place, null, 'nbss_district');
  assert.equal(soilNbss.status, 'no_data');
  assert.equal(soilNbss.value, null);
  assert.equal(soilNbss.provenance.confidence, 'low');

  const crops = await buildCropsLayer(place, 900, 80, 500);
  assert.equal(crops.status, 'no_data');
  assert.equal(crops.value, null);
  assert.equal(crops.provenance.confidence, 'low');
});

test('Searching "Ratnagiri" resolves within 3 km of Ratnagiri town (16.9902, 73.3120)', async () => {
  const { place } = await resolvePlace('Ratnagiri');
  const distKm = haversineKm(place.lat, place.lon, 16.9902, 73.312);
  assert.ok(
    distKm <= 3,
    `Expected "Ratnagiri" within 3 km of 16.9902,73.3120, got (${place.lat}, ${place.lon}) = ${distKm.toFixed(2)} km away`
  );
  assert.equal(place.district, 'Ratnagiri');
});

test('computeSlopeAndAspect and buildFivePointStencil compute accurate terrain gradients', () => {
  const stencil = buildFivePointStencil(18.76363, 73.45275, 500);
  assert.equal(stencil.length, 5);
  assert.equal(stencil[0].label, 'center');

  // Higher on north (700m), lower on south (600m) => downhill slope faces South (180°)
  const slope = computeSlopeAndAspect(650, 700, 600, 650, 650, 500);
  assert.ok(slope.slope_deg > 5 && slope.slope_deg < 6);
  assert.equal(slope.aspect_deg, 180);
  assert.equal(slope.aspect_cardinal, 'S');
  assert.equal(slope.relief_m, 100);
  assert.equal(aspectToCardinal(274), 'W');

  const bbox = computeBoundingBox(18.76363, 73.45275, 2);
  assert.ok(bbox[2] > bbox[0] && bbox[3] > bbox[1]);
});
