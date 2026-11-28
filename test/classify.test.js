import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SECTORS, sectorOfAspect, aspectOfNormal, aspectMask,
  PROBLEM_MIN_SLOPE_DEG, TREELINE_BLEND_M, SLOPE_CLASSES_DEG, SNOW_CLASSES_CM, snowClass,
  DANGER_COLORS, ratingAt, problemApplies,
} from '../src/domain/classify.js';

const band = (lower_m, upper_m, rating, flags = {}) => ({
  lower_m, upper_m, rating, lowerTreeline: false, upperTreeline: false, ...flags,
});

const regionBulletin = {
  regionId: 'DE-BY-30',
  bands: {
    am: [band(-Infinity, 1800, 1), band(1800, Infinity, 2)],
    pm: [band(-Infinity, 1800, 2), band(1800, Infinity, 3)],
  },
  max: { am: 2, pm: 3 },
  problems: [],
};

const problem = (over = {}) => ({
  type: 'wind_slab', aspects: ['N', 'NE', 'E', 'NW'], aspectMask: 0b10000111,
  lower_m: 1800, upper_m: Infinity, lowerTreeline: false, upperTreeline: false,
  period: 'all_day', stability: null, frequency: null, size: null, ...over,
});

test('classify: constants match the contract', () => {
  assert.deepEqual(SECTORS, ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);
  assert.equal(PROBLEM_MIN_SLOPE_DEG, 30);
  assert.equal(TREELINE_BLEND_M, 100);
  assert.deepEqual(SLOPE_CLASSES_DEG, [30, 35, 40]);
  assert.deepEqual(SNOW_CLASSES_CM, [1, 20, 50, 100, 150, 200]);
  assert.deepEqual(DANGER_COLORS, { 1: '#ccff66', 2: '#ffff00', 3: '#ff9900', 4: '#ff0000', 5: '#73161b' });
});

test('classify: sectorOfAspect centres each sector on its compass direction', () => {
  const cases = [
    [0, 0], [22.4, 0], [22.5, 1], [45, 1], [67.4, 1], [90, 2], [135, 3], [180, 4], [225, 5],
    [270, 6], [315, 7], [337.4, 7], [337.5, 0], [359.9, 0], [360, 0], [-45, 7], [405, 1], [-360, 0],
  ];
  for (const [deg, sector] of cases) assert.equal(sectorOfAspect(deg), sector, `aspect ${deg}`);
  assert.equal(sectorOfAspect(NaN), -1, 'no aspect, no sector');
  assert.equal(sectorOfAspect(undefined), -1);
});

test('classify: aspectOfNormal is the downhill compass direction in 0..360', () => {
  assert.equal(aspectOfNormal(0, -1), 0, 'normal leaning north faces north');
  assert.equal(aspectOfNormal(1, 0), 90, 'east');
  assert.equal(aspectOfNormal(0, 1), 180, 'south');
  assert.equal(aspectOfNormal(-1, 0), 270, 'west');
  assert.ok(Math.abs(aspectOfNormal(0.5, -0.5) - 45) < 1e-9);
  assert.ok(Math.abs(aspectOfNormal(-0.5, -0.5) - 315) < 1e-9);
  const nearNorth = aspectOfNormal(-1e-12, -1);
  assert.ok(nearNorth >= 0 && nearNorth < 360, `stays in range: ${nearNorth}`);
  assert.equal(aspectOfNormal(0, 0), 0, 'flat ground gets a defined value');
  assert.equal(sectorOfAspect(aspectOfNormal(0.3, 0.3)), 3, 'south-east slope');
  assert.ok(Number.isNaN(aspectOfNormal(0.5, NaN)), 'a broken normal has no aspect');
  assert.ok(Number.isNaN(aspectOfNormal(NaN, 0.5)));
  assert.equal(sectorOfAspect(aspectOfNormal(0.5, NaN)), -1);
});

test('classify: aspectMask sets bit i for sector i and ignores unknown values', () => {
  assert.equal(aspectMask(['N', 'NE']), 3);
  assert.equal(aspectMask(['NW', 'N', 'NE', 'E']), 0b10000111);
  assert.equal(aspectMask(SECTORS), 255);
  assert.equal(aspectMask(['N', 'N', 'n/a', 'XX', 5, null]), 1);
  assert.equal(aspectMask(['s', ' sw ']), 0b00110000, 'case and blanks are forgiven');
  assert.equal(aspectMask([]), 0);
  assert.equal(aspectMask(undefined), 0);
  assert.equal(aspectMask('N'), 0, 'only arrays count');
});

test('classify: snowClass counts the thresholds reached', () => {
  const cases = [
    [0, 0], [0.9, 0], [1, 1], [19.9, 1], [20, 2], [49, 2], [50, 3], [99, 3], [100, 4], [149, 4],
    [150, 5], [199, 5], [200, 6], [600, 6], [-5, 0],
  ];
  for (const [hs, cls] of cases) assert.equal(snowClass(hs), cls, `hs ${hs}`);
  assert.equal(snowClass(null), 0);
  assert.equal(snowClass(undefined), 0);
  assert.equal(snowClass(NaN), 0);
});

test('classify: ratingAt reads the band of the period, lower bound inclusive', () => {
  assert.equal(ratingAt(regionBulletin, 'am', 900), 1);
  assert.equal(ratingAt(regionBulletin, 'am', 1799.9), 1);
  assert.equal(ratingAt(regionBulletin, 'am', 1800), 2);
  assert.equal(ratingAt(regionBulletin, 'am', 2900), 2);
  assert.equal(ratingAt(regionBulletin, 'pm', 900), 2);
  assert.equal(ratingAt(regionBulletin, 'pm', 1800), 3);
  assert.equal(ratingAt(regionBulletin, 'pm', -50), 2, 'below sea level is still inside the lowest band');
});

test('classify: ratingAt degrades to 0 instead of throwing', () => {
  assert.equal(ratingAt(null, 'am', 1500), 0);
  assert.equal(ratingAt(undefined, 'am', 1500), 0);
  assert.equal(ratingAt({}, 'am', 1500), 0);
  assert.equal(ratingAt(regionBulletin, 'night', 1500), 0, 'unknown period');
  assert.equal(ratingAt(regionBulletin, 'am', NaN), 0);
  assert.equal(ratingAt(regionBulletin, 'am', undefined), 0);
  assert.equal(ratingAt({ bands: { am: [band(1000, 2000, 3)] } }, 'am', 2500), 0, 'outside every band');
  assert.equal(ratingAt({ bands: { am: [null, band(-Infinity, Infinity, 9)] } }, 'am', 100), 0, 'odd rating');
});

test('classify: ratingAt survives a JSON round trip (Infinity becomes null)', () => {
  const copy = JSON.parse(JSON.stringify(regionBulletin));
  assert.equal(copy.bands.am[0].lower_m, null);
  for (const period of ['am', 'pm']) {
    for (const ele of [-100, 0, 1799, 1800, 1801, 3000]) {
      assert.equal(ratingAt(copy, period, ele), ratingAt(regionBulletin, period, ele), `${period} ${ele}`);
    }
  }
});

test('classify: problemApplies needs period, elevation, aspect and a slope of 30 degrees or more', () => {
  const p = problem();
  const at = (over) => problemApplies(p, 'am', { ele_m: 2000, sector: 0, slopeDeg: 35, ...over });
  assert.equal(at({}), true);
  assert.equal(at({ ele_m: 1799 }), false, 'below the lower bound');
  assert.equal(at({ ele_m: 1800 }), true, 'bounds are inclusive');
  assert.equal(at({ sector: 4 }), false, 'south is not in the mask');
  assert.equal(at({ sector: 7 }), true, 'north-west is');
  assert.equal(at({ slopeDeg: 29.9 }), false);
  assert.equal(at({ slopeDeg: PROBLEM_MIN_SLOPE_DEG }), true);
  assert.equal(problemApplies(p, 'pm', { ele_m: 2000, sector: 0, slopeDeg: 35 }), true, 'all_day covers pm');
});

test('classify: problemApplies honours the period and both elevation bounds', () => {
  const where = { ele_m: 1500, sector: 2, slopeDeg: 40 };
  const am = problem({ period: 'am', lower_m: -Infinity, upper_m: 2000 });
  assert.equal(problemApplies(am, 'am', where), true);
  assert.equal(problemApplies(am, 'pm', where), false);
  assert.equal(problemApplies(am, 'am', { ...where, ele_m: 2000 }), true);
  assert.equal(problemApplies(am, 'am', { ...where, ele_m: 2001 }), false);
  const pm = problem({ period: 'pm', lower_m: -Infinity, upper_m: Infinity });
  assert.equal(problemApplies(pm, 'pm', where), true);
  assert.equal(problemApplies(pm, 'am', where), false);
});

test('classify: problemApplies skips a criterion that is not given and rejects broken values', () => {
  const p = problem();
  assert.equal(problemApplies(p, 'am', { ele_m: 2000, sector: 0 }), true, 'no slope given: not tested');
  assert.equal(problemApplies(p, 'am', { ele_m: 2000 }), true, 'no sector given: not tested');
  assert.equal(problemApplies(p, 'am', { sector: 4 }), false);
  assert.equal(problemApplies(p, 'am', {}), true);
  assert.equal(problemApplies(p, 'am'), true);
  assert.equal(problemApplies(p, 'am', null), true);
  assert.equal(problemApplies(p, 'am', { ele_m: NaN, sector: 0, slopeDeg: 35 }), false);
  assert.equal(problemApplies(p, 'am', { ele_m: 2000, sector: NaN, slopeDeg: 35 }), false);
  assert.equal(problemApplies(p, 'am', { ele_m: 2000, sector: -1, slopeDeg: 35 }), false);
  assert.equal(problemApplies(p, 'am', { ele_m: 2000, sector: 8, slopeDeg: 35 }), false);
  assert.equal(problemApplies(p, 'am', { ele_m: 2000, sector: 0, slopeDeg: NaN }), false);
  assert.equal(problemApplies(null, 'am', { ele_m: 2000, sector: 0, slopeDeg: 35 }), false);
  assert.equal(problemApplies({}, 'am', { ele_m: 2000, sector: 0, slopeDeg: 35 }), false);
});

test('classify: problemApplies survives a JSON round trip', () => {
  const p = problem({ lower_m: -Infinity, upper_m: Infinity });
  const copy = JSON.parse(JSON.stringify(p));
  assert.equal(copy.upper_m, null);
  assert.equal(problemApplies(copy, 'am', { ele_m: 700, sector: 1, slopeDeg: 31 }), true);
  const bounded = JSON.parse(JSON.stringify(problem()));
  assert.equal(problemApplies(bounded, 'am', { ele_m: 700, sector: 1, slopeDeg: 31 }), false);
});
