import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { REGION_IDS, regionIndex, buildRegions, DEFAULT_TREELINE_M } from '../src/domain/regions.js';
import { ratingAt, problemApplies, TREELINE_BLEND_M } from '../src/domain/classify.js';
import { PROBLEM_TYPES, normalizeBulletin, bulletinStatus, packBulletin } from '../src/domain/bulletin.js';

const root = resolve(import.meta.dirname, '..');
const readJson = (path) => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const fixture = (name) => readJson(`test/fixtures/bulletin-${name}.json`);

const geojson = readJson('data/raw/regions/DE-BY_micro-regions.geojson');
const names = readJson('data/raw/regions/names.de.json');
const regions = buildRegions(geojson, names);

const ALL_ASPECTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const by = (...suffixes) => suffixes.map((s) => `DE-BY-${s}`);
/** Bands as [lower_m, upper_m, rating] triples. */
const triples = (bands) => bands.map((b) => [b.lower_m, b.upper_m, b.rating]);
const problemOf = (rb, type, period) =>
  rb.problems.filter((p) => p.type === type && (period === undefined || p.period === period));

/** Minimal CAAML bulletin for the synthetic cases. */
const bulletinOf = (over = {}) => ({
  publicationTime: '2026-01-10T16:00:00Z',
  validTime: { startTime: '2026-01-10T16:00:00Z', endTime: '2026-01-11T16:00:00Z' },
  bulletinID: 'synthetic',
  regions: [{ name: 'Werdenfelser Alpen', regionID: 'DE-BY-30' }],
  dangerRatings: [{ mainValue: 'moderate', validTimePeriod: 'all_day' }],
  avalancheProblems: [],
  ...over,
});
const normalizeOne = (over, regionId = 'DE-BY-30') =>
  normalizeBulletin({ bulletins: [bulletinOf(over)] }, regions).regions[regionId];

// --- packed texture helpers: what the shader does, with a hard step instead of the blend --------
const texel = (packed, row, t) => {
  const at = (row * packed.width + t) * 4;
  return Array.from(packed.data.subarray(at, at + 4));
};
function unpackRating(packed, row, period, ele_m) {
  const first = period === 'am' ? 0 : 3;
  const count = texel(packed, row, 14)[period === 'am' ? 0 : 1];
  let rating = 0;
  for (let k = 0; k < count; k++) {
    const [lower_m, value, , used] = texel(packed, row, first + k);
    if (used === 1 && ele_m >= lower_m) rating = value;
  }
  return rating;
}
function unpackProblemApplies(packed, row, k, period, { ele_m, sector }) {
  const [mask, lower_m, upper_m] = texel(packed, row, 6 + 2 * k);
  const [periodMask, , , used] = texel(packed, row, 7 + 2 * k);
  const bit = period === 'am' ? 1 : 2;
  return used === 1 && (periodMask & bit) !== 0 && ((mask >> sector) & 1) === 1 && ele_m >= lower_m && ele_m <= upper_m;
}
const SAMPLE_ELEVATIONS = [0, 800, 1399, 1400, 1499, 1500, 1501, 1699, 1700, 1701, 1799, 1800, 1801, 1999, 2000, 2001, 2962];
/** Every committed real bulletin; 04-08 and 04-25 carry a morning/afternoon split. */
const REAL_DAYS = ['2026-02-15', '2026-03-26', '2026-04-08', '2026-04-13', '2026-04-25'];

// --- real files ----------------------------------------------------------------------------------

test('bulletin: PROBLEM_TYPES lists the CAAML v6 problem types in a fixed order', () => {
  assert.deepEqual(PROBLEM_TYPES, [
    'new_snow', 'wind_slab', 'persistent_weak_layers', 'wet_snow', 'gliding_snow', 'cornices',
    'no_distinct_avalanche_problem', 'favourable_situation',
  ]);
});

test('bulletin 2026-02-15: set-level fields', () => {
  const set = normalizeBulletin(fixture('2026-02-15'), regions);
  assert.equal(set.publicationTime, '2026-02-14T16:00:00Z');
  assert.equal(set.validFrom, '2026-02-14T16:00:00Z');
  assert.equal(set.validTo, '2026-02-15T16:00:00Z');
  assert.equal(set.day, '2026-02-15');
  assert.equal(set.hasDaytimeSplit, false);
  assert.deepEqual(Object.keys(set.regions).sort(), [...REGION_IDS].sort());
  for (const [id, rb] of Object.entries(set.regions)) assert.equal(rb.regionId, id);
});

test('bulletin 2026-02-15: region 12 is 3 above the treeline, the other nine are 2, all are 1 below', () => {
  const set = normalizeBulletin(fixture('2026-02-15'), regions);
  for (const id of REGION_IDS) {
    const rb = set.regions[id];
    const above = id === 'DE-BY-12' ? 3 : 2;
    for (const period of ['am', 'pm']) {
      assert.deepEqual(rb.bands[period], [
        { lower_m: -Infinity, upper_m: DEFAULT_TREELINE_M, rating: 1, lowerTreeline: false, upperTreeline: true },
        { lower_m: DEFAULT_TREELINE_M, upper_m: Infinity, rating: above, lowerTreeline: true, upperTreeline: false },
      ], `${id} ${period}`);
      assert.equal(ratingAt(rb, period, DEFAULT_TREELINE_M - 1), 1);
      assert.equal(ratingAt(rb, period, DEFAULT_TREELINE_M), above);
      assert.equal(ratingAt(rb, period, 2500), above);
    }
    assert.deepEqual(rb.max, { am: above, pm: above }, id);
    assert.equal(rb.treeline_m, DEFAULT_TREELINE_M);
  }
  assert.equal(set.regions['DE-BY-12'].bulletinId, 'cd2b295c-ccaa-427a-b724-cd164e2d5df4');
  assert.equal(set.regions['DE-BY-30'].bulletinId, '86e54c10-4473-4919-b54d-66270bb97043');
});

test('bulletin 2026-02-15: wind slab above the treeline, persistent weak layers above 1800 m or 2000 m', () => {
  const set = normalizeBulletin(fixture('2026-02-15'), regions);
  for (const id of REGION_IDS) {
    const rb = set.regions[id];
    assert.deepEqual(rb.problems.map((p) => p.type), ['wind_slab', 'persistent_weak_layers'], id);
    const [wind, weak] = rb.problems;
    assert.deepEqual(wind, {
      type: 'wind_slab', aspects: ['N', 'NE', 'E', 'SE', 'S', 'NW'], aspectMask: 0b10011111,
      lower_m: DEFAULT_TREELINE_M, upper_m: Infinity, lowerTreeline: true, upperTreeline: false,
      period: 'all_day', stability: null, frequency: null, size: null,
    }, id);
    assert.deepEqual(weak, {
      type: 'persistent_weak_layers', aspects: ['N', 'NE', 'E', 'NW'], aspectMask: 0b10000111,
      lower_m: id === 'DE-BY-12' ? 1800 : 2000, upper_m: Infinity, lowerTreeline: false, upperTreeline: false,
      period: 'all_day', stability: null, frequency: null, size: null,
    }, id);
  }
  const weak12 = set.regions['DE-BY-12'].problems[1];
  assert.equal(problemApplies(weak12, 'am', { ele_m: 1900, sector: 0, slopeDeg: 35 }), true);
  assert.equal(problemApplies(weak12, 'am', { ele_m: 1900, sector: 4, slopeDeg: 35 }), false, 'south is not listed');
  const weak30 = set.regions['DE-BY-30'].problems[1];
  assert.equal(problemApplies(weak30, 'am', { ele_m: 1900, sector: 0, slopeDeg: 35 }), false, 'only above 2000 m');
});

test('bulletin 2026-02-15: German texts are taken over', () => {
  const set = normalizeBulletin(fixture('2026-02-15'), regions);
  const text12 = set.regions['DE-BY-12'].text;
  assert.deepEqual(Object.keys(text12), ['highlights', 'activity', 'snowpack', 'tendency']);
  assert.equal(text12.highlights, 'Vorsicht vor störanfälligem Triebschnee.');
  assert.match(text12.activity, /^Die Lawinengefahr ist oberhalb der Waldgrenze erheblich, unterhalb davon gering\./);
  assert.match(text12.activity, /mittlere Größe\.\nOberhalb von 1800 m/, 'paragraph breaks survive');
  assert.match(text12.snowpack, /^Frischer und älterer Triebschnee liegt häufig auf Graupel/);
  assert.equal(text12.tendency, 'Mit Sturm und Neuschnee zum Wochenbeginn bleibt die Lawinenlage angespannt.');
  assert.equal(set.regions['DE-BY-60'].text.highlights, 'Eingewehte Bereiche sollten gemieden werden.');
  assert.notEqual(set.regions['DE-BY-60'].text, set.regions['DE-BY-30'].text, 'no object shared between regions');
});

test('bulletin: "treeline" resolves to each region\'s own treeline_m', () => {
  const custom = buildRegions(geojson, names, { 'DE-BY-12': { treeline_m: 1800 }, 'DE-BY-60': { treeline_m: 1650 } });
  const set = normalizeBulletin(fixture('2026-02-15'), custom);
  assert.deepEqual(triples(set.regions['DE-BY-12'].bands.am), [[-Infinity, 1800, 1], [1800, Infinity, 3]]);
  assert.deepEqual(triples(set.regions['DE-BY-60'].bands.am), [[-Infinity, 1650, 1], [1650, Infinity, 2]]);
  assert.deepEqual(triples(set.regions['DE-BY-30'].bands.am), [[-Infinity, 1700, 1], [1700, Infinity, 2]]);
  assert.equal(set.regions['DE-BY-12'].treeline_m, 1800);
  assert.equal(set.regions['DE-BY-60'].problems[0].lower_m, 1650);
  assert.equal(set.regions['DE-BY-60'].problems[0].lowerTreeline, true);
});

test('bulletin 2026-04-13: four regions are 1 below 1500 m and 2 above, wet snow on all aspects above 1500 m', () => {
  const set = normalizeBulletin(fixture('2026-04-13'), regions);
  assert.equal(set.publicationTime, '2026-04-12T15:00:00Z');
  assert.equal(set.validTo, '2026-04-13T15:00:00Z');
  assert.equal(set.day, '2026-04-13');
  assert.equal(set.hasDaytimeSplit, false);
  assert.deepEqual(Object.keys(set.regions).sort(), [...REGION_IDS].sort());
  for (const id of by(30, 60, 12, 20)) {
    const rb = set.regions[id];
    for (const period of ['am', 'pm']) {
      assert.deepEqual(rb.bands[period], [
        { lower_m: -Infinity, upper_m: 1500, rating: 1, lowerTreeline: false, upperTreeline: false },
        { lower_m: 1500, upper_m: Infinity, rating: 2, lowerTreeline: false, upperTreeline: false },
      ], `${id} ${period}`);
    }
    assert.deepEqual(rb.max, { am: 2, pm: 2 });
    assert.deepEqual(rb.problems, [{
      type: 'wet_snow', aspects: ALL_ASPECTS, aspectMask: 255,
      lower_m: 1500, upper_m: Infinity, lowerTreeline: false, upperTreeline: false,
      period: 'all_day', stability: null, frequency: null, size: null,
    }], id);
  }
});

test('bulletin 2026-04-13: six regions are 1 throughout, wet snow on NW, W, N, NE, E without elevation bound', () => {
  const set = normalizeBulletin(fixture('2026-04-13'), regions);
  for (const id of by(52, 41, 51, 11, 43, 42)) {
    const rb = set.regions[id];
    for (const period of ['am', 'pm']) {
      assert.deepEqual(rb.bands[period], [
        { lower_m: -Infinity, upper_m: Infinity, rating: 1, lowerTreeline: false, upperTreeline: false },
      ], `${id} ${period}`);
    }
    assert.deepEqual(rb.max, { am: 1, pm: 1 });
    assert.deepEqual(rb.problems, [{
      type: 'wet_snow', aspects: ['N', 'NE', 'E', 'W', 'NW'], aspectMask: 0b11000111,
      lower_m: -Infinity, upper_m: Infinity, lowerTreeline: false, upperTreeline: false,
      period: 'all_day', stability: null, frequency: null, size: null,
    }], id);
  }
});

test('bulletin 2026-04-08 (real morning/afternoon split): ratings rise during the day', () => {
  const set = normalizeBulletin(fixture('2026-04-08'), regions);
  assert.equal(set.day, '2026-04-08');
  assert.equal(set.hasDaytimeSplit, true);
  assert.deepEqual(Object.keys(set.regions).sort(), [...REGION_IDS].sort());
  for (const id of by(30, 60, 12)) {
    const rb = set.regions[id];
    assert.deepEqual(triples(rb.bands.am), [[-Infinity, 1800, 1], [1800, Infinity, 2]], id);
    assert.deepEqual(triples(rb.bands.pm), [[-Infinity, 1800, 2], [1800, Infinity, 3]], id);
    assert.deepEqual(rb.max, { am: 2, pm: 3 });
    assert.equal(ratingAt(rb, 'am', 1400), 1);
    assert.equal(ratingAt(rb, 'pm', 1400), 2);
    assert.equal(ratingAt(rb, 'am', 2400), 2);
    assert.equal(ratingAt(rb, 'pm', 2400), 3);
  }
  for (const id of by(52, 41, 51, 11, 43, 42, 20)) {
    const rb = set.regions[id];
    assert.deepEqual(triples(rb.bands.am), [[-Infinity, Infinity, 1]], id);
    assert.deepEqual(triples(rb.bands.pm), [[-Infinity, Infinity, 2]], id);
    assert.deepEqual(rb.max, { am: 1, pm: 2 });
  }
});

test('bulletin 2026-04-08: problems carry their period; a problem listed for both halves becomes all_day', () => {
  const set = normalizeBulletin(fixture('2026-04-08'), regions);
  const high = set.regions['DE-BY-30'];
  assert.deepEqual(high.problems.map((p) => [p.type, p.period, p.lower_m, p.upper_m]), [
    ['persistent_weak_layers', 'all_day', 1800, Infinity],
    ['gliding_snow', 'am', -Infinity, 2000],
    ['wet_snow', 'pm', 1800, Infinity],
    ['wet_snow', 'pm', -Infinity, 1800],
  ]);
  assert.deepEqual(high.problems[0].aspects, ['N', 'NE', 'E', 'NW']);
  assert.deepEqual(high.problems[1].aspects, ALL_ASPECTS);
  const spot = { ele_m: 1900, sector: 0, slopeDeg: 35 };
  const applying = (period) => high.problems.filter((p) => problemApplies(p, period, spot)).map((p) => p.type);
  assert.deepEqual(applying('am'), ['persistent_weak_layers', 'gliding_snow']);
  assert.deepEqual(applying('pm'), ['persistent_weak_layers', 'wet_snow']);

  const low = set.regions['DE-BY-42'];
  assert.deepEqual(low.problems.map((p) => [p.type, p.period, p.lower_m, p.upper_m, p.aspectMask]), [
    ['gliding_snow', 'am', -Infinity, Infinity, 255],
    ['wet_snow', 'pm', -Infinity, Infinity, 255],
  ]);
});

test('bulletin 2026-04-25: only one of two bulletins is split; morning without, afternoon with an elevation', () => {
  const set = normalizeBulletin(fixture('2026-04-25'), regions);
  assert.equal(set.hasDaytimeSplit, true);
  for (const id of by(30, 60, 12, 20)) {
    const rb = set.regions[id];
    assert.deepEqual(triples(rb.bands.am), [[-Infinity, Infinity, 1]], id);
    assert.deepEqual(triples(rb.bands.pm), [[-Infinity, 1800, 1], [1800, Infinity, 2]], id);
    assert.deepEqual(rb.max, { am: 1, pm: 2 });
    assert.deepEqual(rb.problems.map((p) => [p.type, p.period, p.lower_m, p.upper_m, p.aspectMask]), [
      ['gliding_snow', 'am', 1400, Infinity, 0b11000111],
      ['wet_snow', 'pm', 1800, Infinity, 0b11000111],
      ['wet_snow', 'pm', -Infinity, 1800, 0b11000111],
    ], id);
  }
  for (const id of by(41, 52, 51, 11, 43, 42)) {
    const rb = set.regions[id];
    assert.deepEqual(rb.bands.am, rb.bands.pm, `${id} has no split`);
    assert.deepEqual(triples(rb.bands.am), [[-Infinity, Infinity, 1]]);
    assert.deepEqual(rb.problems.map((p) => [p.type, p.period, p.aspects]), [['gliding_snow', 'all_day', ['N', 'NE', 'NW']]]);
  }
});

test('bulletin 2026-03-26 (unscheduled morning update): rating 4, the same problem type twice', () => {
  const set = normalizeBulletin(fixture('2026-03-26'), regions);
  assert.equal(set.publicationTime, '2026-03-26T06:48:36Z', 'published during the validity period');
  assert.equal(set.validFrom, '2026-03-25T16:00:00Z');
  assert.equal(set.validTo, '2026-03-26T16:00:00Z');
  assert.equal(set.day, '2026-03-26');
  assert.equal(set.hasDaytimeSplit, false);
  assert.deepEqual(Object.keys(set.regions).sort(), [...REGION_IDS].sort());
  const expected = [[by(30, 12), 2, 4], [by(60, 11, 20), 2, 3], [by(52, 41, 51, 43, 42), 1, 2]];
  for (const [ids, below, above] of expected) {
    for (const id of ids) {
      const rb = set.regions[id];
      assert.deepEqual(triples(rb.bands.am), [[-Infinity, 1700, below], [1700, Infinity, above]], id);
      assert.deepEqual(rb.bands.pm, rb.bands.am);
      assert.deepEqual(rb.max, { am: above, pm: above });
    }
  }
  const high = set.regions['DE-BY-30'];
  assert.deepEqual(
    high.problems.map((p) => [p.type, p.lower_m, p.upper_m, p.lowerTreeline, p.upperTreeline, p.aspectMask]),
    [
      ['new_snow', 1700, Infinity, true, false, 255],
      ['new_snow', -Infinity, 1700, false, true, 255],
      ['persistent_weak_layers', 2000, Infinity, false, false, 0b10000011],
      ['gliding_snow', -Infinity, 2000, false, false, 0b00111000],
    ],
  );
  const packed = packBulletin(set);
  const row = regionIndex('DE-BY-30');
  assert.deepEqual(texel(packed, row, 1), [1700, 4, TREELINE_BLEND_M, 1]);
  assert.deepEqual(texel(packed, row, 8), [255, -1e5, 1700, 1]);
  assert.deepEqual(texel(packed, row, 9), [3, 0, TREELINE_BLEND_M, 1]);
  assert.deepEqual(texel(packed, row, 14), [2, 2, 4, 1700]);
  assert.deepEqual(texel(packed, row, 15), [4, 4, 0, 0]);
});

test('bulletin: the feed names every region like names.de.json', () => {
  for (const day of REAL_DAYS) {
    for (const bulletin of fixture(day).bulletins) {
      for (const region of bulletin.regions) assert.equal(region.name, names[region.regionID], `${day} ${region.regionID}`);
    }
  }
});

// --- set-level derivation ------------------------------------------------------------------------

test('bulletin: publicationTime is the latest, validFrom the earliest start, validTo the latest end', () => {
  const caaml = structuredClone(fixture('2026-02-15'));
  caaml.bulletins[1].publicationTime = '2026-02-15T06:30:00+01:00';
  caaml.bulletins[1].validTime = { startTime: '2026-02-15T06:30:00+01:00', endTime: '2026-02-15T17:00:00.500Z' };
  const set = normalizeBulletin(caaml, regions);
  assert.equal(set.publicationTime, '2026-02-15T05:30:00Z', 'offsets are converted to UTC');
  assert.equal(set.validFrom, '2026-02-14T16:00:00Z');
  assert.equal(set.validTo, '2026-02-15T17:00:00.500Z');
});

test('bulletin: day falls back to the Berlin date of validTo when mainDate is missing', () => {
  const dayOf = (endTime, customData) => normalizeBulletin({
    bulletins: [bulletinOf({ validTime: { startTime: '2026-03-28T16:00:00Z', endTime }, customData })],
  }, regions).day;
  assert.equal(dayOf('2026-03-28T16:00:00Z'), '2026-03-28');
  assert.equal(dayOf('2026-03-28T23:30:00Z'), '2026-03-29', 'winter time: UTC+1');
  assert.equal(dayOf('2026-03-29T22:30:00Z'), '2026-03-30', 'summer time: UTC+2');
  assert.equal(dayOf('2026-03-28T16:00:00Z', { ALBINA: { mainDate: '2026-03-27' } }), '2026-03-27', 'mainDate wins');
  assert.equal(dayOf('2026-03-28T16:00:00Z', { ALBINA: { mainDate: 'tomorrow' } }), '2026-03-28', 'odd mainDate is ignored');
  assert.equal(dayOf('2026-03-28T16:00:00Z', 'nonsense'), '2026-03-28');
  assert.equal(dayOf(undefined), null);
});

test('bulletin: a region listed twice takes the bulletin published last', () => {
  const older = bulletinOf({ bulletinID: 'older', dangerRatings: [{ mainValue: 'low' }] });
  const newer = bulletinOf({ bulletinID: 'newer', publicationTime: '2026-01-11T06:00:00Z', dangerRatings: [{ mainValue: 'high' }] });
  for (const order of [[older, newer], [newer, older]]) {
    const rb = normalizeBulletin({ bulletins: order }, regions).regions['DE-BY-30'];
    assert.equal(rb.bulletinId, 'newer');
    assert.equal(rb.max.am, 4);
  }
});

test('bulletin: hasDaytimeSplit also reacts to a single later problem', () => {
  const split = normalizeBulletin({ bulletins: [bulletinOf({
    avalancheProblems: [{ problemType: 'wet_snow', validTimePeriod: 'later', aspects: ['S'] }],
  })] }, regions);
  assert.equal(split.hasDaytimeSplit, true);
  assert.equal(normalizeBulletin({ bulletins: [bulletinOf()] }, regions).hasDaytimeSplit, false);
});

// --- bands ---------------------------------------------------------------------------------------

test('bulletin: a rating without elevation, or with elevation {}, covers every elevation', () => {
  for (const elevation of [undefined, {}, null, 'everywhere']) {
    const rb = normalizeOne({ dangerRatings: [{ mainValue: 'considerable', elevation, validTimePeriod: 'all_day' }] });
    assert.deepEqual(rb.bands.am, [
      { lower_m: -Infinity, upper_m: Infinity, rating: 3, lowerTreeline: false, upperTreeline: false },
    ]);
    assert.deepEqual(rb.bands.pm, rb.bands.am);
    assert.deepEqual(rb.max, { am: 3, pm: 3 });
  }
});

test('bulletin: every mainValue maps to its number, anything else to 0', () => {
  const ratingOf = (mainValue) => normalizeOne({ dangerRatings: [{ mainValue }] }).max.am;
  assert.deepEqual(
    ['low', 'moderate', 'considerable', 'high', 'very_high', 'no_snow', 'no_rating'].map(ratingOf),
    [1, 2, 3, 4, 5, 0, 0],
  );
  for (const odd of ['extreme', '', undefined, null, 7, {}, 'constructor', 'toString', '__proto__']) {
    const rb = normalizeOne({ dangerRatings: [{ mainValue: odd }] });
    assert.deepEqual(triples(rb.bands.am), [[-Infinity, Infinity, 0]], `mainValue ${String(odd)}`);
    assert.deepEqual(rb.max, { am: 0, pm: 0 });
  }
});

test('bulletin: gaps between ratings are filled with rating 0', () => {
  const above = normalizeOne({ dangerRatings: [{ mainValue: 'considerable', elevation: { lowerBound: '2000' } }] });
  assert.deepEqual(triples(above.bands.am), [[-Infinity, 2000, 0], [2000, Infinity, 3]]);
  assert.equal(ratingAt(above, 'am', 1500), 0);

  const holed = normalizeOne({ dangerRatings: [
    { mainValue: 'low', elevation: { upperBound: '1200' } },
    { mainValue: 'high', elevation: { lowerBound: '1800', upperBound: '2400' } },
  ] });
  assert.deepEqual(triples(holed.bands.pm), [[-Infinity, 1200, 1], [1200, 1800, 0], [1800, 2400, 4], [2400, Infinity, 0]]);
  for (const bands of [above.bands.am, holed.bands.pm]) {
    assert.equal(bands[0].lower_m, -Infinity);
    assert.equal(bands.at(-1).upper_m, Infinity);
    for (let i = 1; i < bands.length; i++) assert.equal(bands[i].lower_m, bands[i - 1].upper_m, 'contiguous');
  }
});

test('bulletin: missing or broken dangerRatings give one band of rating 0', () => {
  for (const dangerRatings of [undefined, null, [], 'high', [null, 3, 'x']]) {
    const rb = normalizeOne({ dangerRatings });
    assert.deepEqual(triples(rb.bands.am), [[-Infinity, Infinity, 0]]);
    assert.deepEqual(triples(rb.bands.pm), [[-Infinity, Infinity, 0]]);
    assert.deepEqual(rb.max, { am: 0, pm: 0 });
  }
});

test('bulletin: overlapping ratings take the higher value, equal neighbours merge', () => {
  const overlap = normalizeOne({ dangerRatings: [
    { mainValue: 'moderate', elevation: { upperBound: '2000' } },
    { mainValue: 'considerable', elevation: { lowerBound: '1500' } },
  ] });
  assert.deepEqual(triples(overlap.bands.am), [[-Infinity, 1500, 2], [1500, Infinity, 3]]);

  const same = normalizeOne({ dangerRatings: [
    { mainValue: 'moderate', elevation: { upperBound: '1800' } },
    { mainValue: 'moderate', elevation: { lowerBound: '1800' } },
  ] });
  assert.deepEqual(triples(same.bands.am), [[-Infinity, Infinity, 2]]);

  const mergedBelowTreeline = normalizeOne({ dangerRatings: [
    { mainValue: 'low', elevation: { upperBound: '1500' } },
    { mainValue: 'low', elevation: { lowerBound: '1500', upperBound: 'treeline' } },
    { mainValue: 'moderate', elevation: { lowerBound: 'treeline' } },
  ] });
  assert.deepEqual(mergedBelowTreeline.bands.am, [
    { lower_m: -Infinity, upper_m: 1700, rating: 1, lowerTreeline: false, upperTreeline: true },
    { lower_m: 1700, upper_m: Infinity, rating: 2, lowerTreeline: true, upperTreeline: false },
  ], 'the merged band takes over the treeline flag of its new upper bound');
});

test('bulletin: odd elevation bounds are treated as open, numbers are accepted', () => {
  const odd = normalizeOne({ dangerRatings: [
    { mainValue: 'low', elevation: { upperBound: 'somewhere' } },
    { mainValue: 'moderate', elevation: { lowerBound: {} } },
  ] });
  assert.deepEqual(triples(odd.bands.am), [[-Infinity, Infinity, 2]]);

  const numeric = normalizeOne({ dangerRatings: [
    { mainValue: 'low', elevation: { upperBound: 1600 } },
    { mainValue: 'moderate', elevation: { lowerBound: ' 1600 ' } },
  ] });
  assert.deepEqual(triples(numeric.bands.am), [[-Infinity, 1600, 1], [1600, Infinity, 2]]);

  const upperCase = normalizeOne({ dangerRatings: [
    { mainValue: 'low', elevation: { upperBound: 'Treeline' } },
    { mainValue: 'moderate', elevation: { lowerBound: 'TREELINE' } },
  ] });
  assert.deepEqual(upperCase.bands.am.map((b) => [b.lowerTreeline, b.upperTreeline]), [[false, true], [true, false]]);

  const inverted = normalizeOne({ dangerRatings: [{ mainValue: 'high', elevation: { lowerBound: '2000', upperBound: '1000' } }] });
  assert.deepEqual(triples(inverted.bands.am), [[-Infinity, Infinity, 0]], 'an inverted range covers nothing');

  const overflow = '9'.repeat(400); // Number(...) is Infinity
  const huge = normalizeOne({
    dangerRatings: [{ mainValue: 'high', elevation: { lowerBound: overflow } }],
    avalancheProblems: [{ problemType: 'wind_slab', aspects: ['N'], elevation: { lowerBound: overflow, upperBound: -Infinity } }],
  });
  assert.deepEqual(triples(huge.bands.am), [[-Infinity, Infinity, 4]], 'a bound that is not a finite number is open');
  assert.deepEqual([huge.problems[0].lower_m, huge.problems[0].upper_m], [-Infinity, Infinity]);
});

test('bulletin: a period takes its own ratings; all_day ratings fill what they leave open', () => {
  const rb = normalizeOne({ dangerRatings: [
    { mainValue: 'moderate', validTimePeriod: 'all_day' },
    { mainValue: 'high', elevation: { lowerBound: '2000' }, validTimePeriod: 'later' },
  ] });
  assert.deepEqual(triples(rb.bands.am), [[-Infinity, Infinity, 2]]);
  assert.deepEqual(triples(rb.bands.pm), [[-Infinity, 2000, 2], [2000, Infinity, 4]]);
  assert.deepEqual(rb.max, { am: 2, pm: 4 });

  const lower = normalizeOne({ dangerRatings: [
    { mainValue: 'considerable', validTimePeriod: 'all_day' },
    { mainValue: 'low', validTimePeriod: 'earlier' },
  ] });
  assert.deepEqual(triples(lower.bands.am), [[-Infinity, Infinity, 1]], 'the period entry wins over all_day');
  assert.deepEqual(triples(lower.bands.pm), [[-Infinity, Infinity, 3]]);
});

test('bulletin: an unknown validTimePeriod is skipped, a missing one means all_day', () => {
  const rb = normalizeOne({
    dangerRatings: [{ mainValue: 'high', validTimePeriod: 'tonight' }, { mainValue: 'low' }],
    avalancheProblems: [
      { problemType: 'wind_slab', validTimePeriod: 'tonight', aspects: ['N'] },
      { problemType: 'new_snow', aspects: ['N'] },
    ],
  });
  assert.deepEqual(rb.max, { am: 1, pm: 1 });
  assert.deepEqual(rb.problems.map((p) => [p.type, p.period]), [['new_snow', 'all_day']]);
});

// --- problems ------------------------------------------------------------------------------------

test('bulletin: a problem with elevation {} or without elevation has open bounds', () => {
  for (const elevation of [{}, undefined, null]) {
    const [p] = normalizeOne({ avalancheProblems: [{ problemType: 'wet_snow', elevation, aspects: ['S', 'SW'] }] }).problems;
    assert.deepEqual(p, {
      type: 'wet_snow', aspects: ['S', 'SW'], aspectMask: 0b00110000,
      lower_m: -Infinity, upper_m: Infinity, lowerTreeline: false, upperTreeline: false,
      period: 'all_day', stability: null, frequency: null, size: null,
    });
  }
});

test('bulletin: missing or broken avalancheProblems give an empty list', () => {
  for (const avalancheProblems of [undefined, null, 'none', {}, [null, 4, 'x', {}, { problemType: 7 }, { problemType: ' ' }]]) {
    assert.deepEqual(normalizeOne({ avalancheProblems }).problems, []);
  }
  const { avalancheProblems, ...withoutKey } = bulletinOf();
  assert.deepEqual(normalizeBulletin({ bulletins: [withoutKey] }, regions).regions['DE-BY-30'].problems, []);
});

test('bulletin: problem bounds, treeline flags and the optional EAWS matrix fields', () => {
  const [p, q] = normalizeOne({ avalancheProblems: [
    {
      problemType: 'wind_slab', aspects: ['N'], validTimePeriod: 'earlier',
      elevation: { lowerBound: 'treeline', upperBound: '2400' },
      snowpackStability: 'poor', frequency: 'some', avalancheSize: 2,
    },
    { problemType: 'gliding_snow', aspects: ['S'], elevation: { upperBound: 'treeline' }, snowpackStability: 5, avalancheSize: 'big' },
  ] }).problems;
  assert.deepEqual(p, {
    type: 'wind_slab', aspects: ['N'], aspectMask: 1,
    lower_m: 1700, upper_m: 2400, lowerTreeline: true, upperTreeline: false,
    period: 'am', stability: 'poor', frequency: 'some', size: 2,
  });
  assert.deepEqual([q.lower_m, q.upper_m, q.lowerTreeline, q.upperTreeline], [-Infinity, 1700, false, true]);
  assert.deepEqual([q.stability, q.frequency, q.size], [null, null, null]);
});

test('bulletin: aspects are sorted clockwise from north; a missing list means every aspect, "n/a" means none', () => {
  const problems = normalizeOne({ avalancheProblems: [
    { problemType: 'wind_slab', aspects: ['W', 'N', 'E', 'N', 'n/a'] },
    { problemType: 'new_snow' },
    { problemType: 'wet_snow', aspects: ['n/a'] },
    { problemType: 'cornices', aspects: 'N' },
  ] }).problems;
  assert.deepEqual(problems.map((p) => [p.type, p.aspects, p.aspectMask]), [
    ['wind_slab', ['N', 'E', 'W'], 0b01000101],
    ['new_snow', ALL_ASPECTS, 255],
    ['wet_snow', [], 0],
    ['cornices', ALL_ASPECTS, 255],
  ]);
});

test('bulletin: an unknown problem type is kept as it is', () => {
  const [p] = normalizeOne({ avalancheProblems: [{ problemType: 'ice_fall', aspects: ['N'] }] }).problems;
  assert.equal(p.type, 'ice_fall');
  assert.equal(PROBLEM_TYPES.includes(p.type), false);
});

test('bulletin: identical problems of both day halves merge, different ones stay apart', () => {
  const problems = normalizeOne({ avalancheProblems: [
    { problemType: 'persistent_weak_layers', validTimePeriod: 'earlier', aspects: ['N', 'NE'], elevation: { lowerBound: '1800' } },
    { problemType: 'wet_snow', validTimePeriod: 'later', aspects: ['S'] },
    { problemType: 'persistent_weak_layers', validTimePeriod: 'later', aspects: ['NE', 'N'], elevation: { lowerBound: '1800' } },
    { problemType: 'wind_slab', validTimePeriod: 'earlier', aspects: ['N'], elevation: { lowerBound: '2000' } },
    { problemType: 'wind_slab', validTimePeriod: 'later', aspects: ['N'], elevation: { lowerBound: '2200' } },
    { problemType: 'wet_snow', validTimePeriod: 'later', aspects: ['S'] },
  ] }).problems;
  assert.deepEqual(problems.map((p) => [p.type, p.period, p.lower_m]), [
    ['persistent_weak_layers', 'all_day', 1800],
    ['wet_snow', 'pm', -Infinity],
    ['wind_slab', 'am', 2000],
    ['wind_slab', 'pm', 2200],
  ]);
});

// --- texts ---------------------------------------------------------------------------------------

test('bulletin: text fields lose their HTML tags and get their entities decoded', () => {
  const rb = normalizeOne({
    avalancheActivity: {
      highlights: '<b>Vorsicht</b> &amp; Zur&uuml;ckhaltung&nbsp;&ndash; &quot;Triebschnee&quot;',
      comment: '<p>Erster Absatz.</p><p>Zweiter   Absatz<br/>mit Umbruch.</p>\r\n<ul><li>Punkt &#228;</li><li>Punkt &#xFC;</li></ul>',
    },
    snowpackStructure: { comment: 'Schneeh&ouml;he &lt; 50 cm &amp;amp; S&uuml;dh&auml;nge aper <!-- intern --><script>alert(1)</script>' },
    tendency: [{ highlights: 'Gefahr <i>steigt</i>.', comment: 'Mehr &Auml;nderung am Abend.' }, null, { highlights: 'Danach ruhiger.' }],
  });
  assert.equal(rb.text.highlights, 'Vorsicht & Zurückhaltung – "Triebschnee"');
  assert.equal(rb.text.activity, 'Erster Absatz.\nZweiter Absatz\nmit Umbruch.\n\nPunkt ä\nPunkt ü');
  assert.equal(rb.text.snowpack, 'Schneehöhe < 50 cm &amp; Südhänge aper');
  assert.equal(rb.text.tendency, 'Gefahr steigt.\nMehr Änderung am Abend.\nDanach ruhiger.');
});

test('bulletin: missing or odd text fields become empty strings', () => {
  for (const over of [
    {},
    { avalancheActivity: null, snowpackStructure: 'text', tendency: 'steigend' },
    { avalancheActivity: { highlights: 5, comment: {} }, snowpackStructure: { comment: null }, tendency: [5, null, {}] },
  ]) {
    assert.deepEqual(normalizeOne(over).text, { highlights: '', activity: '', snowpack: '', tendency: '' });
  }
  const single = normalizeOne({ tendency: { highlights: 'Bleibt gleich.' } });
  assert.equal(single.text.tendency, 'Bleibt gleich.', 'a single tendency object is read too');
  const unknownEntity = normalizeOne({ avalancheActivity: { highlights: '5 < 6 &foo; &#99999999; a<b' } });
  assert.equal(unknownEntity.text.highlights, '5 < 6 &foo; &#99999999; a<b');
});

// --- tolerance -----------------------------------------------------------------------------------

test('bulletin: a region id the app does not know is left out', () => {
  const set = normalizeBulletin({ bulletins: [bulletinOf({
    regions: [
      { name: 'Tirol', regionID: 'AT-07-01' }, { name: 'Alt', regionID: 'DE-BY-10' }, { regionID: 'DE-BY-99' },
      null, 'DE-BY-20', { regionID: 42 }, {}, { name: 'Werdenfelser Alpen', regionID: 'DE-BY-30' },
    ],
  })] }, regions);
  assert.deepEqual(Object.keys(set.regions), ['DE-BY-30']);

  const foreign = normalizeBulletin({ bulletins: [bulletinOf({ regions: [{ regionID: 'AT-07-01' }] })] }, regions);
  assert.deepEqual(foreign.regions, {});
  assert.equal(foreign.validTo, '2026-01-11T16:00:00Z');
  for (const odd of [undefined, null, 'DE-BY-30', {}]) {
    assert.deepEqual(normalizeBulletin({ bulletins: [bulletinOf({ regions: odd })] }, regions).regions, {});
  }
});

test('bulletin: only regions present in the feed appear in the set', () => {
  const caaml = structuredClone(fixture('2026-04-13'));
  caaml.bulletins.pop();
  const set = normalizeBulletin(caaml, regions);
  assert.deepEqual(Object.keys(set.regions).sort(), by(12, 20, 30, 60));
});

test('bulletin: the parser never throws on a broken feed', () => {
  const empty = { publicationTime: null, validFrom: null, validTo: null, day: null, hasDaytimeSplit: false, regions: {} };
  for (const caaml of [null, undefined, 42, 'text', [], {}, { bulletins: null }, { bulletins: 'x' }, { bulletins: {} },
    { bulletins: [] }, { bulletins: [null, 5, 'str', [], {}] }]) {
    assert.deepEqual(normalizeBulletin(caaml, regions), empty, JSON.stringify(caaml));
  }
  const odd = normalizeBulletin({ bulletins: [bulletinOf({
    publicationTime: 'yesterday', validTime: 'always', bulletinID: 99, customData: [], dangerRatings: {}, lang: 3,
  })] }, regions);
  assert.equal(odd.publicationTime, null);
  assert.equal(odd.validTo, null);
  assert.equal(odd.day, null);
  assert.equal(odd.regions['DE-BY-30'].bulletinId, '99');
  assert.deepEqual(odd.regions['DE-BY-30'].max, { am: 0, pm: 0 });
});

test('bulletin: 2000 randomly damaged real feeds never throw and keep the invariants', () => {
  let seed = 20260215;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const ODD = [
    null, undefined, 0, -1, 7, 1e9, NaN, Infinity, '', 'x', 'treeline', '99999', '9'.repeat(400), '-100', '1e3', true,
    [], {}, [null], { a: 1 }, 'earlier', 'later', 'all_day', 'very_high', 'no_snow', 'constructor', '__proto__',
    '<b>&amp;</b>', ['N', 'n/a', 3], { lowerBound: '2000', upperBound: '1000' },
    { lowerBound: 'treeline', upperBound: 'treeline' }, { lowerBound: 1500.5 }, '2026-13-45T99:99:99Z', '2026-02-15',
  ];
  const damage = (node, depth = 0) => {
    const keys = node !== null && typeof node === 'object' ? Object.keys(node) : [];
    if (keys.length === 0) return;
    const key = pick(keys);
    const child = node[key];
    if (random() < 0.35 || depth > 6 || child === null || typeof child !== 'object') {
      if (random() < 0.15) delete node[key];
      else node[key] = structuredClone(pick(ODD));
    } else damage(child, depth + 1);
  };
  const feeds = REAL_DAYS.map(fixture);
  const now = new Date('2026-03-01T00:00:00Z');
  let regionBulletins = 0;
  for (let round = 0; round < 2000; round++) {
    const caaml = structuredClone(pick(feeds));
    for (let hits = 1 + Math.floor(random() * 4); hits > 0; hits--) damage(caaml);
    const where = `round ${round}`;
    let set;
    let packed;
    assert.doesNotThrow(() => {
      set = normalizeBulletin(caaml, regions);
      packed = packBulletin(set);
      packBulletin(JSON.parse(JSON.stringify(set)));
      bulletinStatus(set, now);
    }, where);
    assert.ok(packed.data.every(Number.isFinite), `${where}: packed values are finite`);
    for (const rb of Object.values(set.regions)) {
      regionBulletins++;
      for (const period of ['am', 'pm']) {
        const bands = rb.bands[period];
        assert.equal(bands[0].lower_m, -Infinity, where);
        assert.equal(bands.at(-1).upper_m, Infinity, where);
        bands.forEach((band, i) => {
          assert.ok(Number.isInteger(band.rating) && band.rating >= 0 && band.rating <= 5, `${where}: rating ${band.rating}`);
          assert.ok(band.lower_m < band.upper_m, `${where}: ascending`);
          if (i > 0) assert.equal(band.lower_m, bands[i - 1].upper_m, `${where}: contiguous`);
          if (i > 0) assert.notEqual(band.rating, bands[i - 1].rating, `${where}: equal neighbours are merged`);
        });
        assert.equal(rb.max[period], Math.max(...bands.map((band) => band.rating)), where);
      }
      for (const problem of rb.problems) {
        assert.ok(Number.isInteger(problem.aspectMask) && problem.aspectMask >= 0 && problem.aspectMask <= 255, where);
        assert.ok(['all_day', 'am', 'pm'].includes(problem.period), where);
        assert.ok(problem.lower_m < Infinity && problem.upper_m > -Infinity, `${where}: problem bounds`);
      }
      for (const value of Object.values(rb.text)) assert.equal(typeof value, 'string', where);
    }
  }
  assert.ok(regionBulletins > 5000, `${regionBulletins} region bulletins survived the damage`);
});

test('bulletin: the regions argument may be missing or odd', () => {
  const caaml = fixture('2026-02-15');
  const fallback = normalizeBulletin(caaml);
  assert.deepEqual(Object.keys(fallback.regions).sort(), [...REGION_IDS].sort(), 'falls back to REGION_IDS');
  assert.equal(fallback.regions['DE-BY-12'].bands.am[1].lower_m, DEFAULT_TREELINE_M);
  assert.deepEqual(normalizeBulletin(caaml, []).regions, {}, 'an empty list knows no region');
  const partial = normalizeBulletin(caaml, [null, { id: 'DE-BY-12' }, { id: 'DE-BY-30', treeline_m: 'high' }, { id: 7 }]);
  assert.deepEqual(Object.keys(partial.regions).sort(), by(12, 30));
  assert.equal(partial.regions['DE-BY-30'].treeline_m, DEFAULT_TREELINE_M);
});

test('bulletin: the fixtures are not modified by normalizing', () => {
  const caaml = fixture('2026-04-08');
  const before = JSON.stringify(caaml);
  normalizeBulletin(caaml, regions);
  assert.equal(JSON.stringify(caaml), before);
});

// --- status --------------------------------------------------------------------------------------

test('bulletinStatus: none, archive, current, expired', () => {
  const set = normalizeBulletin(fixture('2026-02-15'), regions);
  const validTo = new Date('2026-02-15T16:00:00Z');
  assert.equal(bulletinStatus(null, validTo), 'none');
  assert.equal(bulletinStatus(undefined, validTo), 'none');
  assert.equal(bulletinStatus(null, validTo, { archive: true }), 'none');
  assert.equal(bulletinStatus(normalizeBulletin({ bulletins: [] }, regions), validTo), 'none', 'a set without regions');
  assert.equal(bulletinStatus(set, new Date('2026-02-15T08:00:00Z')), 'current');
  assert.equal(bulletinStatus(set, new Date('2026-02-14T12:00:00Z')), 'current', 'published early still counts as current');
  assert.equal(bulletinStatus(set, validTo), 'current', 'now equal to validTo');
  assert.equal(bulletinStatus(set, new Date(validTo.getTime() + 1)), 'expired');
  assert.equal(bulletinStatus(set, new Date('2026-11-28T12:00:00Z')), 'expired');
  assert.equal(bulletinStatus(set, new Date('2026-11-28T12:00:00Z'), { archive: true }), 'archive');
  assert.equal(bulletinStatus(set, new Date('2026-02-15T08:00:00Z'), { archive: true }), 'archive');
  assert.equal(bulletinStatus(set, new Date('2026-02-15T08:00:00Z'), { archive: false }), 'current');
  assert.equal(bulletinStatus(set, new Date('2026-02-15T08:00:00Z'), null), 'current');
});

test('bulletinStatus: a set without a readable validTo or without a readable now is expired', () => {
  const noEnd = normalizeBulletin({ bulletins: [bulletinOf({ validTime: undefined })] }, regions);
  assert.equal(noEnd.validTo, null);
  assert.equal(bulletinStatus(noEnd, new Date('2026-01-11T08:00:00Z')), 'expired');
  const set = normalizeBulletin(fixture('2026-02-15'), regions);
  assert.equal(bulletinStatus(set, new Date('nonsense')), 'expired');
  assert.equal(bulletinStatus(set, undefined), 'expired');
});

// --- packed texture ------------------------------------------------------------------------------

test('packBulletin: 16 x 11 RGBA floats, row 0 and absent regions are zero', () => {
  const packed = packBulletin(normalizeBulletin(fixture('2026-02-15'), regions));
  assert.equal(packed.width, 16);
  assert.equal(packed.height, 11);
  assert.ok(packed.data instanceof Float32Array);
  assert.equal(packed.data.length, 16 * 11 * 4);
  assert.ok(packed.data.subarray(0, 16 * 4).every((v) => v === 0), 'row 0');

  const caaml = structuredClone(fixture('2026-04-13'));
  caaml.bulletins.pop();
  const partial = packBulletin(normalizeBulletin(caaml, regions));
  for (const id of by(52, 41, 51, 11, 43, 42)) {
    const row = regionIndex(id);
    assert.ok(partial.data.subarray(row * 64, (row + 1) * 64).every((v) => v === 0), `${id} is not in the feed`);
  }
  assert.equal(texel(partial, regionIndex('DE-BY-30'), 14)[0], 2);

  for (const none of [null, undefined, {}, { regions: null }, { regions: { 'DE-BY-30': null, 'AT-07-01': {} } }]) {
    const zero = packBulletin(none);
    assert.equal(zero.data.length, 16 * 11 * 4);
    assert.ok(zero.data.every((v) => v === 0));
  }
});

test('packBulletin: texel layout of a winter day with a treeline bound', () => {
  const set = normalizeBulletin(fixture('2026-02-15'), regions);
  const packed = packBulletin(set);
  const row = regionIndex('DE-BY-12');
  assert.equal(row, 2);
  // bands: lower_m, rating, blend at the lower bound, used
  assert.deepEqual(texel(packed, row, 0), [-1e5, 1, 0, 1]);
  assert.deepEqual(texel(packed, row, 1), [1700, 3, TREELINE_BLEND_M, 1]);
  assert.deepEqual(texel(packed, row, 2), [0, 0, 0, 0]);
  assert.deepEqual(texel(packed, row, 3), [-1e5, 1, 0, 1]);
  assert.deepEqual(texel(packed, row, 4), [1700, 3, TREELINE_BLEND_M, 1]);
  assert.deepEqual(texel(packed, row, 5), [0, 0, 0, 0]);
  // problems: mask, lower_m, upper_m, type index + 1 | period mask, blend lower, blend upper, used
  assert.deepEqual(texel(packed, row, 6), [0b10011111, 1700, 1e5, PROBLEM_TYPES.indexOf('wind_slab') + 1]);
  assert.deepEqual(texel(packed, row, 7), [3, TREELINE_BLEND_M, 0, 1]);
  assert.deepEqual(texel(packed, row, 8), [0b10000111, 1800, 1e5, PROBLEM_TYPES.indexOf('persistent_weak_layers') + 1]);
  assert.deepEqual(texel(packed, row, 9), [3, 0, 0, 1]);
  for (const t of [10, 11, 12, 13]) assert.deepEqual(texel(packed, row, t), [0, 0, 0, 0]);
  // counts and maxima
  assert.deepEqual(texel(packed, row, 14), [2, 2, 2, 1700]);
  assert.deepEqual(texel(packed, row, 15), [3, 3, 0, 0]);
});

test('packBulletin: texel layout of the split day', () => {
  const packed = packBulletin(normalizeBulletin(fixture('2026-04-08'), regions));
  const row = regionIndex('DE-BY-30');
  assert.deepEqual(texel(packed, row, 0), [-1e5, 1, 0, 1]);
  assert.deepEqual(texel(packed, row, 1), [1800, 2, 0, 1]);
  assert.deepEqual(texel(packed, row, 3), [-1e5, 2, 0, 1]);
  assert.deepEqual(texel(packed, row, 4), [1800, 3, 0, 1]);
  assert.deepEqual(texel(packed, row, 6), [0b10000111, 1800, 1e5, 3]);
  assert.deepEqual(texel(packed, row, 7), [3, 0, 0, 1], 'weak layers all day');
  assert.deepEqual(texel(packed, row, 8), [255, -1e5, 2000, 5]);
  assert.deepEqual(texel(packed, row, 9), [1, 0, 0, 1], 'gliding snow in the morning');
  assert.deepEqual(texel(packed, row, 10), [255, 1800, 1e5, 4]);
  assert.deepEqual(texel(packed, row, 11), [2, 0, 0, 1], 'wet snow in the afternoon');
  assert.deepEqual(texel(packed, row, 12), [255, -1e5, 1800, 4]);
  assert.deepEqual(texel(packed, row, 13), [2, 0, 0, 1]);
  assert.deepEqual(texel(packed, row, 14), [2, 2, 4, 1700]);
  assert.deepEqual(texel(packed, row, 15), [2, 3, 0, 0]);
  const low = regionIndex('DE-BY-42');
  assert.deepEqual(texel(packed, low, 14), [1, 1, 2, 1700]);
  assert.deepEqual(texel(packed, low, 15), [1, 2, 0, 0]);
});

test('packBulletin: decoding gives the same answers as ratingAt and problemApplies', () => {
  let ratings = 0;
  let problemChecks = 0;
  for (const name of REAL_DAYS) {
    const set = normalizeBulletin(fixture(name), regions);
    const packed = packBulletin(set);
    for (const [id, rb] of Object.entries(set.regions)) {
      const row = regionIndex(id);
      assert.equal(texel(packed, row, 14)[2], rb.problems.length, `${name} ${id} problem count`);
      for (const period of ['am', 'pm']) {
        assert.equal(texel(packed, row, 15)[period === 'am' ? 0 : 1], rb.max[period]);
        for (const ele_m of SAMPLE_ELEVATIONS) {
          assert.equal(unpackRating(packed, row, period, ele_m), ratingAt(rb, period, ele_m), `${name} ${id} ${period} ${ele_m} m`);
          ratings++;
          rb.problems.forEach((problem, k) => {
            for (let sector = 0; sector < 8; sector++) {
              assert.equal(
                unpackProblemApplies(packed, row, k, period, { ele_m, sector }),
                problemApplies(problem, period, { ele_m, sector, slopeDeg: 35 }),
                `${name} ${id} ${period} ${problem.type} ${ele_m} m sector ${sector}`,
              );
              problemChecks++;
            }
          });
        }
      }
    }
  }
  assert.equal(ratings, REAL_DAYS.length * 10 * 2 * SAMPLE_ELEVATIONS.length);
  assert.ok(problemChecks > 10000, `${problemChecks} problem checks`);
});

test('packBulletin: a set that went through JSON packs to the same texture', () => {
  for (const name of REAL_DAYS) {
    const set = normalizeBulletin(fixture(name), regions);
    const copy = JSON.parse(JSON.stringify(set));
    assert.equal(copy.regions['DE-BY-30'].bands.am[0].lower_m, null, 'JSON has no Infinity');
    assert.deepEqual(packBulletin(copy), packBulletin(set), name);
  }
});

test('packBulletin: more than three bands keep the boundaries of the highest-rated band', () => {
  const set = normalizeBulletin({ bulletins: [bulletinOf({ dangerRatings: [
    { mainValue: 'low', elevation: { upperBound: '1000' } },
    { mainValue: 'moderate', elevation: { lowerBound: '1000', upperBound: '1500' } },
    { mainValue: 'considerable', elevation: { lowerBound: '1500', upperBound: '2000' } },
    { mainValue: 'high', elevation: { lowerBound: '2000', upperBound: '2500' } },
    { mainValue: 'considerable', elevation: { lowerBound: '2500' } },
  ] })] }, regions);
  const rb = set.regions['DE-BY-30'];
  assert.equal(rb.bands.am.length, 5, 'the set itself keeps every band');
  const packed = packBulletin(set);
  const row = regionIndex('DE-BY-30');
  assert.deepEqual(texel(packed, row, 0), [-1e5, 3, 0, 1]);
  assert.deepEqual(texel(packed, row, 1), [2000, 4, 0, 1]);
  assert.deepEqual(texel(packed, row, 2), [2500, 3, 0, 1]);
  assert.deepEqual(texel(packed, row, 14).slice(0, 2), [3, 3]);
  assert.deepEqual(texel(packed, row, 15), [4, 4, 0, 0]);
  for (const ele_m of [500, 1200, 1700, 1999, 2000, 2300, 2499, 2500, 2900]) {
    const packedRating = unpackRating(packed, row, 'am', ele_m);
    assert.ok(packedRating >= ratingAt(rb, 'am', ele_m), `never below the bulletin at ${ele_m} m`);
    if (ele_m >= 2000) assert.equal(packedRating, ratingAt(rb, 'am', ele_m));
  }
});

test('packBulletin: more than four problems keep the first four; an unknown type packs as type 0', () => {
  const types = ['new_snow', 'ice_fall', 'wet_snow', 'gliding_snow', 'cornices', 'wind_slab'];
  const set = normalizeBulletin({ bulletins: [bulletinOf({
    avalancheProblems: types.map((problemType, i) => ({ problemType, aspects: ['N'], elevation: { lowerBound: String(1000 + 100 * i) } })),
  })] }, regions);
  assert.equal(set.regions['DE-BY-30'].problems.length, 6);
  const packed = packBulletin(set);
  const row = regionIndex('DE-BY-30');
  assert.equal(texel(packed, row, 14)[2], 4);
  assert.deepEqual([6, 8, 10, 12].map((t) => texel(packed, row, t)[3]), [1, 0, 4, 5]);
  assert.deepEqual([6, 8, 10, 12].map((t) => texel(packed, row, t)[1]), [1000, 1100, 1200, 1300]);
  assert.deepEqual([7, 9, 11, 13].map((t) => texel(packed, row, t)[3]), [1, 1, 1, 1]);
});

test('packBulletin: a treeline upper bound of a problem sets the upper blend', () => {
  const set = normalizeBulletin({ bulletins: [bulletinOf({
    avalancheProblems: [{ problemType: 'gliding_snow', aspects: ['S'], elevation: { upperBound: 'treeline' }, validTimePeriod: 'later' }],
  })] }, regions);
  const packed = packBulletin(set);
  const row = regionIndex('DE-BY-30');
  assert.deepEqual(texel(packed, row, 6), [16, -1e5, 1700, 5]);
  assert.deepEqual(texel(packed, row, 7), [2, 0, TREELINE_BLEND_M, 1]);
});
