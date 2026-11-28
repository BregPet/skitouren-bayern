import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tourConditions, terrainFacts } from '../src/domain/conditions.js';
import { normalizeBulletin } from '../src/domain/bulletin.js';
import { normalizeStations } from '../src/domain/stations.js';
import { fitSnow } from '../src/domain/snow.js';
import { buildRegions } from '../src/domain/regions.js';

const root = resolve(import.meta.dirname, '..');
const json = (p) => JSON.parse(readFileSync(resolve(root, p), 'utf8'));
const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b}`);

const regions = buildRegions(json('data/raw/regions/DE-BY_micro-regions.geojson'), json('data/raw/regions/names.de.json'));
const tours = json('public/data/static/tours.json');
const tourById = (id) => tours.find((t) => t.id === id);
const rotwand = tourById('osm:r2667740'); // Spitzingsee – Rotwand, 1083 m to 1884 m, region DE-BY-42
const bulletin = (day) => normalizeBulletin(json(`test/fixtures/bulletin-${day}.json`), regions);
const during = (set) => new Date(Date.parse(set.validTo) - 3600e3);

// A synthetic tour: 100 samples climbing from 1000 m to 1990 m on a 35 degree north-east slope.
function slopeTour({ region = 6, aspect = 45, corridor = 35 } = {}) {
  const n = 100;
  return {
    id: 'test', name: 'Test', start: { x: 0, z: 0, ele_m: 1000 }, summit: { x: 0, z: -2000, ele_m: 1990 }, maxEle_m: 1990,
    profile: {
      step_m: 25,
      ele: Array.from({ length: n }, (_, i) => 1000 + i * 10),
      slope: new Array(n).fill(20),
      corridorSlope: new Array(n).fill(corridor),
      aspect: new Array(n).fill(aspect),
      region: new Array(n).fill(region),
    },
  };
}

test('terrainFacts: aspect and steepness shares of the route', () => {
  const t = terrainFacts(slopeTour());
  assert.equal(t.samples, 100);
  assert.equal(t.aspectShare[1], 1, 'everything faces north-east');
  assert.equal(t.steepAspectShare[1], 1);
  assert.deepEqual(t.corridorShare, { 30: 1, 35: 1, 40: 0 });
  assert.equal(t.maxSlopeDeg, 20);
  assert.equal(t.maxCorridorSlopeDeg, 35);
  const real = terrainFacts(rotwand);
  close(real.aspectShare.reduce((s, v) => s + v, 0), 1, 0.01);
  assert.ok(real.corridorShare[30] >= real.corridorShare[35] && real.corridorShare[35] >= real.corridorShare[40]);
});

test('no bulletin: the card says so and still carries terrain', () => {
  const card = tourConditions(rotwand, { now: new Date('2026-11-28T12:00:00Z') });
  assert.equal(card.bulletin.status, 'none');
  assert.equal(card.bulletin.am, null);
  assert.equal(card.bulletin.treelineAssumed_m, null);
  assert.equal(card.snow.start, null);
  assert.deepEqual(card.snow.stations, []);
  assert.equal(card.terrain.samples, rotwand.profile.ele.length);
});

test('2026-02-15: treeline bands on a synthetic route in DE-BY-42', () => {
  const set = bulletin('2026-02-15'); // DE-BY-42: 2 above the treeline, 1 below; weak layers above 2000 m on NW, N, NE, E
  const card = tourConditions(slopeTour(), { bulletin: set, now: during(set) });
  assert.equal(card.bulletin.status, 'current');
  assert.equal(card.bulletin.treelineAssumed_m, 1700);
  assert.equal(card.bulletin.hasDaytimeSplit, false);
  const [region] = card.bulletin.am.regions;
  assert.equal(region.regionId, 'DE-BY-42');
  assert.equal(region.share, 1);
  assert.deepEqual(region.bands.map((b) => [b.rating, b.share, b.toTreeline, b.fromTreeline]), [[1, 0.7, true, false], [2, 0.3, false, true]]);
  assert.equal(card.bulletin.am.maxRating, 2);
  assert.deepEqual(card.bulletin.pm, card.bulletin.am, 'no daytime split: both periods state the same');
  // the weak-layer problem starts at 2000 m: this route ends at 1990 m, so no sample lies inside it
  const weak = region.problems.find((p) => p.type === 'persistent_weak_layers');
  assert.equal(weak.lower_m, 2000);
  assert.equal(weak.shareInElevation, 0);
  assert.equal(weak.shareSteep, 0);
});

test('2026-04-13: a problem counts only on its aspects and on steep terrain', () => {
  const set = bulletin('2026-04-13'); // DE-BY-42: rating 1 throughout, wet snow on NW, W, N, NE, E without an elevation bound
  const now = during(set);
  const onAspect = tourConditions(slopeTour({ aspect: 45 }), { bulletin: set, now }).bulletin.am.regions[0];
  const wet = onAspect.problems.find((p) => p.type === 'wet_snow');
  assert.deepEqual([wet.shareInElevation, wet.shareInAspect, wet.shareSteep], [1, 1, 1]);
  assert.equal(wet.steepestAffectedDeg, 35);
  assert.equal(onAspect.bands.length, 1);
  assert.equal(onAspect.bands[0].from_m, null);
  assert.equal(onAspect.bands[0].to_m, null);

  const south = tourConditions(slopeTour({ aspect: 180 }), { bulletin: set, now }).bulletin.am.regions[0];
  const wetSouth = south.problems.find((p) => p.type === 'wet_snow');
  assert.deepEqual([wetSouth.shareInElevation, wetSouth.shareInAspect, wetSouth.shareSteep], [1, 0, 0]);

  const flat = tourConditions(slopeTour({ aspect: 45, corridor: 20 }), { bulletin: set, now }).bulletin.am.regions[0];
  const wetFlat = flat.problems.find((p) => p.type === 'wet_snow');
  assert.deepEqual([wetFlat.shareInAspect, wetFlat.shareSteep, wetFlat.steepestAffectedDeg], [1, 0, null]);
});

test('2026-04-08: morning and afternoon differ on a real split day', () => {
  const set = bulletin('2026-04-08'); // DE-BY-42 is one of the seven regions with 1 in the morning and 2 in the afternoon
  const card = tourConditions(rotwand, { bulletin: set, now: during(set) });
  assert.equal(card.bulletin.hasDaytimeSplit, true);
  assert.equal(card.bulletin.am.maxRating, 1);
  assert.equal(card.bulletin.pm.maxRating, 2);
  assert.equal(card.bulletin.am.regions[0].regionId, 'DE-BY-42');
  close(card.bulletin.am.regions[0].share, 1, 0.02);
});

test('expired and archive states', () => {
  const set = bulletin('2026-02-15');
  const late = new Date(Date.parse(set.validTo) + 3600e3);
  assert.equal(tourConditions(rotwand, { bulletin: set, now: late }).bulletin.status, 'expired');
  const card = tourConditions(rotwand, { bulletin: set, now: late, archive: true });
  assert.equal(card.bulletin.status, 'archive');
  assert.equal(card.bulletin.day, '2026-02-15');
  assert.ok(card.bulletin.am.regions.length >= 1, 'an archive bulletin is still shown');
});

test('a region without a bulletin entry is listed without bands', () => {
  const set = bulletin('2026-02-15');
  delete set.regions['DE-BY-42'];
  const region = tourConditions(slopeTour(), { bulletin: set, now: during(set) }).bulletin.am.regions[0];
  assert.equal(region.hasBulletin, false);
  assert.deepEqual(region.bands, []);
  assert.equal(region.max, null);
});

test('snow: estimate at start and summit next to the nearest stations', () => {
  const feed = json('test/fixtures/stations-2026-11-28.json');
  const now = new Date(feed.fixture.fetchedAt);
  const stations = normalizeStations(feed, { regions, now });
  const snowModel = fitSnow(stations, { now, regions });
  const card = tourConditions(rotwand, { snowModel, stations, now });
  assert.ok(card.snow.start.hs_cm >= 0 && card.snow.summit.hs_cm > card.snow.start.hs_cm, 'more snow at the summit');
  assert.equal(card.snow.summit.ele_m, rotwand.maxEle_m);
  assert.equal(card.snow.mae_cm, 7.7);
  assert.ok(card.snow.relError > 0.2 && card.snow.relError < 0.5);
  assert.equal(card.snow.stationsInFit, 117);
  assert.equal(card.snow.stations.length, 3);
  for (const s of card.snow.stations) {
    assert.ok(s.dist_km <= 25 && Number.isFinite(s.hs_cm) && s.name, JSON.stringify(s));
  }
  assert.ok(card.snow.stations[0].dist_km <= card.snow.stations[2].dist_km + 15, 'ranked by distance and elevation match');
});

test('every baked tour produces a card without NaN', () => {
  const set = bulletin('2026-04-08');
  const feed = json('test/fixtures/stations-2026-11-28.json');
  const now = new Date(feed.fixture.fetchedAt);
  const stations = normalizeStations(feed, { regions, now });
  const snowModel = fitSnow(stations, { now, regions });
  for (const tour of tours) {
    const card = tourConditions(tour, { bulletin: set, archive: true, snowModel, stations, now });
    const text = JSON.stringify(card);
    assert.ok(!text.includes('NaN') && !text.includes('Infinity'), `${tour.id} ${tour.name}`);
    assert.ok(card.bulletin.am.regions.length >= 1, `${tour.name} lies in a region`);
    const total = card.bulletin.am.regions.reduce((s, r) => s + r.bands.reduce((b, x) => b + x.share, 0), 0);
    assert.ok(total > 0.5 && total <= 1.001, `${tour.name}: band shares sum to ${total}`);
  }
});
