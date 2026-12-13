import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFivePointStencil,
  computeBoundingBox,
  computeSlopeAndAspect,
  findNearestDistrict,
  haversineKm,
  isWithinMaharashtraBounds,
  matchDistrictByName,
  parsePlaceOrCoords,
} from './geo';
import { MH_DISTRICTS } from './data/mhDistricts';

test('MH_DISTRICTS contains all 36 official Maharashtra districts', () => {
  assert.equal(MH_DISTRICTS.length, 36);
  const ids = new Set(MH_DISTRICTS.map((d) => d.id));
  assert.equal(ids.size, 36);
});

test('parsePlaceOrCoords distinguishes coordinates, 6-digit Maharashtra PINs, and place names', () => {
  assert.deepEqual(parsePlaceOrCoords('18.76363, 73.45275'), {
    kind: 'coords',
    lat: 18.76363,
    lon: 73.45275,
  });
  assert.deepEqual(parsePlaceOrCoords('410405'), { kind: 'pin', pin: '410405' });
  assert.deepEqual(parsePlaceOrCoords('Waksai, Maharashtra'), {
    kind: 'place',
    query: 'Waksai, Maharashtra',
  });
});

test('matchDistrictByName resolves renamed Maharashtra district aliases', () => {
  assert.equal(matchDistrictByName('Ahmednagar District')?.id, 'ahilyanagar');
  assert.equal(matchDistrictByName('Aurangabad')?.id, 'chhatrapati_sambhajinagar');
  assert.equal(matchDistrictByName('Osmanabad')?.id, 'dharashiv');
  assert.equal(matchDistrictByName('Chandrapur')?.division, 'Nagpur');
});

test('haversineKm and findNearestDistrict identify golden regions accurately', () => {
  const distPuneToChandrapur = haversineKm(18.5204, 73.8567, 20.0968, 79.5046);
  assert.ok(distPuneToChandrapur > 580 && distPuneToChandrapur < 650);

  assert.equal(findNearestDistrict(18.76363, 73.45275).district.id, 'raigad');
  assert.equal(findNearestDistrict(20.09676, 79.50455).district.id, 'chandrapur');
  assert.equal(findNearestDistrict(17.28261, 73.45698).district.id, 'ratnagiri');
});

test('isWithinMaharashtraBounds accepts Maharashtra points and rejects outside points', () => {
  assert.equal(isWithinMaharashtraBounds(18.76363, 73.45275), true);
  assert.equal(isWithinMaharashtraBounds(20.09676, 79.50455), true);
  assert.equal(isWithinMaharashtraBounds(28.6139, 77.209), false); // New Delhi
});

test('buildFivePointStencil and computeSlopeAndAspect compute downhill aspect and slope', () => {
  const stencil = buildFivePointStencil(18.76363, 73.45275, 500);
  assert.equal(stencil.length, 5);
  assert.equal(stencil[0].label, 'center');

  // Higher in North (700m), lower in South (500m) -> downhill aspect is South (180 deg)
  const slopeInfo = computeSlopeAndAspect(600, 700, 500, 600, 600, 500);
  assert.equal(slopeInfo.aspect_cardinal, 'S');
  assert.equal(slopeInfo.relief_m, 200);
  assert.ok(slopeInfo.slope_deg > 11 && slopeInfo.slope_deg < 12);

  const bbox = computeBoundingBox(18.76363, 73.45275, 2);
  assert.ok(bbox[0] < 18.76363 && bbox[2] > 18.76363);
  assert.ok(bbox[1] < 73.45275 && bbox[3] > 73.45275);
});
