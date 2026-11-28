// pack-eval.js is the plain-JS twin of the terrain shader's pack logic. These tests build packs by
// hand from the tables in CONTRACT.md ("packBulletin", "packSnow"); they do not use the packers of
// the other streams, so a disagreement between packer and evaluator shows up in one place only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evalBands, bandWeights, evalProblem, problemWeight, evalSnow, sectorOfNormal, maxRating, PACK_OPEN_M,
} from '../src/terrain/pack-eval.js';

const W = 16;
const H = 11;

/** Empty bulletin pack plus a texel writer: put(row, texel, r, g, b, a). */
function bulletinPack() {
  const data = new Float32Array(W * H * 4);
  const put = (row, texel, r, g, b, a) => data.set([r, g, b, a], (row * W + texel) * 4);
  return { pack: { data, width: W, height: H }, put };
}

/** Region 4: am 1 below 1800 m, 3 above; pm 1 / 2 from the treeline (1700 m, blended) / 3 from 2200 m. */
function bandsFixture() {
  const { pack, put } = bulletinPack();
  put(4, 0, -PACK_OPEN_M, 1, 0, 1);
  put(4, 1, 1800, 3, 0, 1);
  put(4, 3, -PACK_OPEN_M, 1, 0, 1);
  put(4, 4, 1700, 2, 100, 1);
  put(4, 5, 2200, 3, 0, 1);
  put(4, 14, 2, 3, 0, 1700);
  put(4, 15, 3, 3, 0, 0);
  // region 7: one band without a rating
  put(7, 0, -PACK_OPEN_M, 0, 0, 1);
  put(7, 3, -PACK_OPEN_M, 0, 0, 1);
  put(7, 14, 1, 1, 0, 1700);
  return pack;
}

test('evalBands: rating of the band that contains the elevation, lower bound inclusive', () => {
  const pack = bandsFixture();
  assert.equal(evalBands(pack, 4, 'am', 600), 1);
  assert.equal(evalBands(pack, 4, 'am', 1799.9), 1);
  assert.equal(evalBands(pack, 4, 'am', 1800), 3);
  assert.equal(evalBands(pack, 4, 'am', 2900), 3);
});

test('evalBands: morning and afternoon read their own texels', () => {
  const pack = bandsFixture();
  assert.equal(evalBands(pack, 4, 'pm', 1699), 1);
  assert.equal(evalBands(pack, 4, 'pm', 1700), 2);
  assert.equal(evalBands(pack, 4, 'pm', 1800), 2);
  assert.equal(evalBands(pack, 4, 'pm', 2199.99), 2);
  assert.equal(evalBands(pack, 4, 'pm', 2200), 3);
});

test('evalBands: no data, no region, no rating all give 0', () => {
  const pack = bandsFixture();
  assert.equal(evalBands(null, 4, 'am', 2000), 0);
  assert.equal(evalBands(pack, 0, 'am', 2000), 0, 'row 0 is "no region"');
  assert.equal(evalBands(pack, 5, 'am', 2000), 0, 'region without bands');
  assert.equal(evalBands(pack, 11, 'am', 2000), 0, 'row outside the pack');
  assert.equal(evalBands(pack, -1, 'am', 2000), 0);
  assert.equal(evalBands(pack, 4.5, 'am', 2000), 0);
  assert.equal(evalBands(pack, 7, 'am', 2000), 0, 'band with rating 0');
  assert.equal(evalBands(pack, 4, 'am', NaN), 0);
  assert.equal(evalBands(pack, 4, 'noon', 2000), 0, 'unknown period');
});

test('evalBands: the band count limits how many texels are read, and an unused texel is skipped', () => {
  const { pack, put } = bulletinPack();
  put(2, 0, -PACK_OPEN_M, 2, 0, 1);
  put(2, 1, 1500, 4, 0, 1);       // beyond the count: must be ignored
  put(2, 14, 1, 0, 0, 1700);
  assert.equal(evalBands(pack, 2, 'am', 2500), 2);
  put(2, 14, 2, 0, 0, 1700);
  assert.equal(evalBands(pack, 2, 'am', 2500), 4);
  put(2, 1, 1500, 4, 0, 0);       // A = 0: not used
  assert.equal(evalBands(pack, 2, 'am', 2500), 2);
});

test('evalBands: below the first lower bound nothing is rated', () => {
  const { pack, put } = bulletinPack();
  put(3, 0, 1000, 2, 0, 1);
  put(3, 14, 1, 0, 0, 1700);
  assert.equal(evalBands(pack, 3, 'am', 999), 0);
  assert.equal(evalBands(pack, 3, 'am', 1000), 2);
});

test('bandWeights: hard step without a blend width', () => {
  const pack = bandsFixture();
  assert.deepEqual(bandWeights(pack, 4, 'am', 1799), [0, 1, 0, 0, 0, 0]);
  assert.deepEqual(bandWeights(pack, 4, 'am', 1800), [0, 0, 0, 1, 0, 0]);
  assert.deepEqual(bandWeights(null, 4, 'am', 1800), [1, 0, 0, 0, 0, 0]);
  assert.deepEqual(bandWeights(pack, 0, 'am', 1800), [1, 0, 0, 0, 0, 0]);
});

test('bandWeights: a treeline bound blends +-100 m (the stored blend value) around the bound', () => {
  const pack = bandsFixture();
  const at = (ele) => bandWeights(pack, 4, 'pm', ele);
  assert.deepEqual(at(1600), [0, 1, 0, 0, 0, 0], 'blend starts 100 m below');
  assert.deepEqual(at(1800), [0, 0, 1, 0, 0, 0], 'and ends 100 m above');
  assert.deepEqual(at(1700), [0, 0.5, 0.5, 0, 0, 0]);
  const w = at(1750);                         // smoothstep(0.75) = 0.84375
  assert.ok(Math.abs(w[2] - 0.84375) < 1e-9 && Math.abs(w[1] - 0.15625) < 1e-9, JSON.stringify(w));
  for (const ele of [1500, 1600, 1690, 1710, 1799, 2199, 2200, 2500]) {
    const sum = at(ele).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `weights sum to 1 at ${ele} m`);
  }
});

test('bandWeights and evalBands agree on the leading rating', () => {
  const pack = bandsFixture();
  for (let ele = 500; ele <= 3000; ele += 7) {
    for (const period of ['am', 'pm']) {
      const w = bandWeights(pack, 4, period, ele);
      const lead = w.indexOf(Math.max(...w));
      // exactly on a blended bound both sides weigh 0.5; evalBands takes the upper band there
      if (period === 'pm' && ele === 1700) continue;
      assert.equal(lead, evalBands(pack, 4, period, ele), `${period} ${ele} m`);
    }
  }
});

test('maxRating reads texel 15', () => {
  const pack = bandsFixture();
  assert.equal(maxRating(pack, 4, 'am'), 3);
  assert.equal(maxRating(pack, 4, 'pm'), 3);
  assert.equal(maxRating(pack, 5, 'am'), 0);
  assert.equal(maxRating(null, 4, 'am'), 0);
});

const N = 1, NE = 2, E = 4, SE = 8, S = 16, SW = 32, NW = 128;

/** Region 4: wind slab on N, NE, E, NW above 1800 m all day; wet snow on SE, S, SW below the treeline in the afternoon. */
function problemFixture() {
  const { pack, put } = bulletinPack();
  put(4, 6, N | NE | E | NW, 1800, PACK_OPEN_M, 2);
  put(4, 7, 3, 0, 0, 1);
  put(4, 8, SE | S | SW, -PACK_OPEN_M, 1700, 4);
  put(4, 9, 2, 0, 100, 1);       // upper bound is the treeline: blended
  put(4, 14, 0, 0, 2, 1700);
  return pack;
}

test('evalProblem: aspect sector, elevation range and steepness must all match', () => {
  const pack = problemFixture();
  const spot = { ele_m: 1900, sector: 0, steepDeg: 35 };
  assert.equal(evalProblem(pack, 4, 'am', spot), true);
  assert.equal(evalProblem(pack, 4, 'am', { ...spot, sector: 7 }), true, 'NW is in the mask');
  assert.equal(evalProblem(pack, 4, 'am', { ...spot, sector: 4 }), false, 'S is not');
  assert.equal(evalProblem(pack, 4, 'am', { ...spot, sector: 6 }), false, 'W is not');
  assert.equal(evalProblem(pack, 4, 'am', { ...spot, ele_m: 1799.9 }), false);
  assert.equal(evalProblem(pack, 4, 'am', { ...spot, ele_m: 1800 }), true, 'lower bound inclusive');
  assert.equal(evalProblem(pack, 4, 'am', { ...spot, steepDeg: 29.99 }), false);
  assert.equal(evalProblem(pack, 4, 'am', { ...spot, steepDeg: 30 }), true, '30 degrees counts');
});

test('evalProblem: the period mask selects morning or afternoon problems', () => {
  const pack = problemFixture();
  const sunny = { ele_m: 1400, sector: 4, steepDeg: 38 };
  assert.equal(evalProblem(pack, 4, 'am', sunny), false, 'wet snow is an afternoon problem');
  assert.equal(evalProblem(pack, 4, 'pm', sunny), true);
  assert.equal(evalProblem(pack, 4, 'pm', { ...sunny, ele_m: 1700 }), true, 'upper bound inclusive');
  assert.equal(evalProblem(pack, 4, 'pm', { ...sunny, ele_m: 1700.1 }), false);
  assert.equal(evalProblem(pack, 4, 'pm', { ele_m: 1900, sector: 1, steepDeg: 31 }), true, 'all-day problem still applies');
});

test('evalProblem: no data, wrong region, bad input', () => {
  const pack = problemFixture();
  const spot = { ele_m: 1900, sector: 0, steepDeg: 35 };
  assert.equal(evalProblem(null, 4, 'am', spot), false);
  assert.equal(evalProblem(pack, 0, 'am', spot), false);
  assert.equal(evalProblem(pack, 3, 'am', spot), false);
  assert.equal(evalProblem(pack, 4, 'am', { ...spot, sector: -1 }), false);
  assert.equal(evalProblem(pack, 4, 'am', { ...spot, sector: 8 }), false);
  assert.equal(evalProblem(pack, 4, 'am', { ...spot, ele_m: NaN }), false);
  assert.equal(evalProblem(pack, 4, 'am', { ...spot, steepDeg: NaN }), false);
  assert.equal(evalProblem(pack, 4, 'am', {}), false);
});

test('evalProblem: the problem count and the used flag gate the slots', () => {
  const { pack, put } = bulletinPack();
  const spot = { ele_m: 2000, sector: 2, steepDeg: 40 };
  put(1, 6, E, -PACK_OPEN_M, PACK_OPEN_M, 1);
  put(1, 7, 3, 0, 0, 1);
  put(1, 14, 0, 0, 0, 1700);
  assert.equal(evalProblem(pack, 1, 'am', spot), false, 'count 0');
  put(1, 14, 0, 0, 1, 1700);
  assert.equal(evalProblem(pack, 1, 'am', spot), true);
  put(1, 7, 3, 0, 0, 0);
  assert.equal(evalProblem(pack, 1, 'am', spot), false, 'A = 0: slot not used');
  // the fourth slot (texels 12 and 13) is read as well
  put(1, 12, E, -PACK_OPEN_M, PACK_OPEN_M, 3);
  put(1, 13, 1, 0, 0, 1);
  put(1, 14, 0, 0, 4, 1700);
  assert.equal(evalProblem(pack, 1, 'am', spot), true);
  assert.equal(evalProblem(pack, 1, 'pm', spot), false);
});

test('evalProblem: packed types 7 and 8 are not hazards, type 0 (unknown) is', () => {
  const spot = { ele_m: 2000, sector: 2, steepDeg: 40 };
  for (const [type, expected] of [[0, true], [1, true], [6, true], [7, false], [8, false]]) {
    const { pack, put } = bulletinPack();
    put(1, 6, E, -PACK_OPEN_M, PACK_OPEN_M, type);
    put(1, 7, 3, 0, 0, 1);
    put(1, 14, 0, 0, 1, 1700);
    assert.equal(evalProblem(pack, 1, 'am', spot), expected, `type ${type}`);
    assert.equal(problemWeight(pack, 1, 'am', spot), expected ? 1 : 0, `weight, type ${type}`);
  }
  // a non-hazard entry does not hide a real problem in a later slot
  const { pack, put } = bulletinPack();
  put(1, 6, E, -PACK_OPEN_M, PACK_OPEN_M, 8);
  put(1, 7, 3, 0, 0, 1);
  put(1, 8, E, 1900, PACK_OPEN_M, 2);
  put(1, 9, 3, 0, 0, 1);
  put(1, 14, 0, 0, 2, 1700);
  assert.equal(evalProblem(pack, 1, 'am', spot), true);
  assert.equal(evalProblem(pack, 1, 'am', { ...spot, ele_m: 1500 }), false);
});

test('problemWeight: blended bounds fade, hard bounds cut', () => {
  const pack = problemFixture();
  const sunny = { sector: 4, steepDeg: 38 };
  assert.equal(problemWeight(pack, 4, 'pm', { ...sunny, ele_m: 1600 }), 1);
  assert.equal(problemWeight(pack, 4, 'pm', { ...sunny, ele_m: 1700 }), 0.5, 'centre of the blend at the treeline');
  assert.equal(problemWeight(pack, 4, 'pm', { ...sunny, ele_m: 1750 }), 0.15625);
  assert.equal(problemWeight(pack, 4, 'pm', { ...sunny, ele_m: 1800 }), 0);
  assert.equal(problemWeight(pack, 4, 'am', { ...sunny, ele_m: 1600 }), 0);
  const shady = { sector: 0, steepDeg: 38 };
  assert.equal(problemWeight(pack, 4, 'am', { ...shady, ele_m: 1799 }), 0);
  assert.equal(problemWeight(pack, 4, 'am', { ...shady, ele_m: 1800 }), 1);
  assert.equal(problemWeight(pack, 4, 'am', { ...shady, ele_m: 1800, steepDeg: 20 }), 0);
});

/** 4 x 2 texels over x 0..400, z 0..200: snow line 1000 m in the west to 1300 m in the east. */
function snowFixture() {
  const width = 4, height = 2;
  const data = new Float32Array(width * height * 4);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      data.set([1000 + 100 * i, 0.08, j === 0 ? 1 : 0.5, 400], (j * width + i) * 4);
    }
  }
  return { data, width, height, bounds: { x0: 0, z0: 0, x1: 400, z1: 200 } };
}

const near = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps;

test('evalSnow: hs = clamp(gradient * (ele - snowline), 0, cap) at a texel centre', () => {
  const pack = snowFixture();
  const s = evalSnow(pack, 50, 50, 2000);
  assert.ok(near(s.hs_cm, 80), `hs ${s.hs_cm}`);
  assert.ok(near(s.conf, 1));
  assert.ok(near(evalSnow(pack, 350, 50, 2000).hs_cm, 0.08 * 700));
  assert.equal(evalSnow(pack, 50, 50, 900).hs_cm, 0, 'below the snow line');
  assert.equal(evalSnow(pack, 50, 50, 1000).hs_cm, 0, 'on the snow line');
  assert.equal(evalSnow(pack, 50, 50, 9000).hs_cm, 400, 'capped');
});

test('evalSnow: bilinear between texel centres, clamped outside the bounds', () => {
  const pack = snowFixture();
  assert.ok(near(evalSnow(pack, 100, 50, 2000).hs_cm, 0.08 * (2000 - 1050)), 'halfway between two columns');
  assert.ok(near(evalSnow(pack, 50, 100, 2000).conf, 0.75), 'halfway between the rows');
  assert.ok(near(evalSnow(pack, 175, 75, 2000).hs_cm, 0.08 * (2000 - 1125)));
  assert.ok(near(evalSnow(pack, 175, 75, 2000).conf, 0.875));
  // texture clamp: beyond the outer texel centres the edge value holds
  assert.ok(near(evalSnow(pack, 10, 10, 2000).hs_cm, 80));
  assert.ok(near(evalSnow(pack, -5000, 50, 2000).hs_cm, 80));
  assert.ok(near(evalSnow(pack, 9000, 9000, 2000).hs_cm, 0.08 * 700));
  assert.ok(near(evalSnow(pack, 9000, 9000, 2000).conf, 0.5));
});

test('evalSnow: no pack or bad input give no snow and no confidence', () => {
  assert.deepEqual(evalSnow(null, 0, 0, 2000), { hs_cm: 0, conf: 0 });
  assert.deepEqual(evalSnow(snowFixture(), NaN, 0, 2000), { hs_cm: 0, conf: 0 });
  assert.deepEqual(evalSnow(snowFixture(), 0, 0, NaN), { hs_cm: 0, conf: 0 });
});

test('sectorOfNormal: the direction a slope faces, 0 = N clockwise to 7 = NW', () => {
  // model frame: x east, z south; a north face has a normal pointing to -z
  assert.equal(sectorOfNormal(0, -1), 0);
  assert.equal(sectorOfNormal(0.7, -0.7), 1);
  assert.equal(sectorOfNormal(1, 0), 2);
  assert.equal(sectorOfNormal(0.7, 0.7), 3);
  assert.equal(sectorOfNormal(0, 1), 4);
  assert.equal(sectorOfNormal(-0.7, 0.7), 5);
  assert.equal(sectorOfNormal(-1, 0), 6);
  assert.equal(sectorOfNormal(-0.7, -0.7), 7);
  assert.equal(sectorOfNormal(0, 0), 0, 'flat ground counts as north, like aspectOfNormal');
  // sector borders sit at 22.5 degrees: just east of that is NE, just west is N
  const deg = (a) => [Math.sin((a * Math.PI) / 180), -Math.cos((a * Math.PI) / 180)];
  assert.equal(sectorOfNormal(...deg(22.4)), 0);
  assert.equal(sectorOfNormal(...deg(22.6)), 1);
  assert.equal(sectorOfNormal(...deg(337.4)), 7);
  assert.equal(sectorOfNormal(...deg(337.6)), 0);
});

test('evalSnow: an optional elevation range lowers the confidence outside it, not the depth', () => {
  const pack = { ...snowFixture(), support: { minEle_m: 1000, maxEle_m: 2500 } };
  assert.ok(near(evalSnow(pack, 50, 50, 2000).conf, 1), 'inside the range');
  assert.ok(near(evalSnow(pack, 50, 50, 2800).conf, 0.5), '300 m above: half');
  assert.ok(near(evalSnow(pack, 50, 50, 400).conf, 1 / 5), '600 m below: a fifth');
  assert.ok(near(evalSnow(pack, 50, 50, 2800).hs_cm, 0.08 * 1800), 'depth unchanged');
  const wide = { ...snowFixture(), support: { minEle_m: 1000, maxEle_m: 2500, margin_m: 600 } };
  assert.ok(near(evalSnow(wide, 50, 50, 3100).conf, 0.5), 'own margin');
});

// --- against the packers of the other streams, on the committed fixtures -------------------------
// pack-eval reads what packBulletin / packSnow write. The hard-step functions must agree with
// ratingAt / problemApplies / snowAt, otherwise the map and the tour cards would disagree.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildRegions, regionIndex } from '../src/domain/regions.js';
import { ratingAt, problemApplies } from '../src/domain/classify.js';
import { normalizeBulletin, packBulletin } from '../src/domain/bulletin.js';
import { normalizeStations } from '../src/domain/stations.js';
import { fitSnow, packSnow, snowAt } from '../src/domain/snow.js';
import { gridBounds, gridSpec } from '../src/geo/mercator.js';

const root = resolve(import.meta.dirname, '..');
const readJson = (path) => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const regions = buildRegions(readJson('data/raw/regions/DE-BY_micro-regions.geojson'), readJson('data/raw/regions/names.de.json'));
const bulletinFixtures = readdirSync(resolve(root, 'test/fixtures')).filter((name) => /^bulletin-.*\.json$/.test(name));
const NO_HAZARD = new Set(['no_distinct_avalanche_problem', 'favourable_situation']);

test('real bulletins: evalBands on the pack equals ratingAt on the bulletin', () => {
  assert.ok(bulletinFixtures.length >= 3, 'bulletin fixtures present');
  let compared = 0;
  for (const name of bulletinFixtures) {
    const set = normalizeBulletin(readJson(`test/fixtures/${name}`), regions);
    const pack = packBulletin(set);
    for (const [id, rb] of Object.entries(set.regions)) {
      for (const period of ['am', 'pm']) {
        for (let ele = 300; ele <= 3000; ele += 25) {
          assert.equal(evalBands(pack, regionIndex(id), period, ele), ratingAt(rb, period, ele), `${name} ${id} ${period} ${ele} m`);
          compared++;
        }
        assert.equal(maxRating(pack, regionIndex(id), period), rb.max[period], `${name} ${id} ${period} max`);
      }
    }
  }
  assert.ok(compared > 5000, `${compared} comparisons`);
});

test('real bulletins: evalProblem on the pack equals problemApplies over the hazard problems', () => {
  let compared = 0, hits = 0;
  for (const name of bulletinFixtures) {
    const set = normalizeBulletin(readJson(`test/fixtures/${name}`), regions);
    const pack = packBulletin(set);
    for (const [id, rb] of Object.entries(set.regions)) {
      const hazards = rb.problems.slice(0, 4).filter((p) => !NO_HAZARD.has(p.type));
      for (const period of ['am', 'pm']) {
        for (let ele = 400; ele <= 2900; ele += 100) {
          for (let sector = 0; sector < 8; sector++) {
            for (const steepDeg of [29, 30, 41]) {
              const want = hazards.some((p) => problemApplies(p, period, { ele_m: ele, sector, slopeDeg: steepDeg }));
              assert.equal(evalProblem(pack, regionIndex(id), period, { ele_m: ele, sector, steepDeg }), want, `${name} ${id} ${period} ${ele} m sector ${sector} ${steepDeg} deg`);
              compared++;
              if (want) hits++;
            }
          }
        }
      }
    }
  }
  assert.ok(compared > 20000 && hits > 500, `${compared} comparisons, ${hits} hits`);
});

test('real snow pack: evalSnow at the texel centres equals snowAt on the model', () => {
  const feed = readJson('test/fixtures/stations-2026-11-28.json');
  const now = new Date(feed.fixture.fetchedAt);
  const stations = normalizeStations(feed, { regions, now });
  const model = fitSnow(stations, { now, regions });
  assert.ok(model, 'the fixture gives a model');
  const bounds = gridBounds(gridSpec());
  const pack = { ...packSnow(model, bounds), support: model.support };
  let compared = 0;
  for (let j = 0; j < pack.height; j += 3) {
    for (let i = 0; i < pack.width; i += 5) {
      const x = bounds.x0 + ((i + 0.5) / pack.width) * (bounds.x1 - bounds.x0);
      const z = bounds.z0 + ((j + 0.5) / pack.height) * (bounds.z1 - bounds.z0);
      for (const ele of [300, 900, 1500, 2200, 3200]) {
        const got = evalSnow(pack, x, z, ele);
        const want = snowAt(model, x, z, ele);
        assert.ok(Math.abs(got.hs_cm - want.hs_cm) < 0.01, `hs at ${i},${j} ${ele} m: ${got.hs_cm} vs ${want.hs_cm}`);
        assert.ok(Math.abs(got.conf - want.conf) < 1e-4, `conf at ${i},${j} ${ele} m: ${got.conf} vs ${want.conf}`);
        compared++;
      }
    }
  }
  assert.ok(compared > 400);
});
