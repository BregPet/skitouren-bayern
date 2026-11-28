import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { normalizeStations, dedupeStations } from '../src/domain/stations.js';
import { buildRegions } from '../src/domain/regions.js';
import { BBOX, toModel } from '../src/geo/mercator.js';

const root = resolve(import.meta.dirname, '..');
const readJson = (path) => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const regions = buildRegions(readJson('data/raw/regions/DE-BY_micro-regions.geojson'), readJson('data/raw/regions/names.de.json'));
const feed = readJson('test/fixtures/stations-2026-11-28.json');
const NOW = new Date(feed.fixture.fetchedAt);

const KEYS = [
  'id', 'name', 'operator', 'lon', 'lat', 'ele_m', 'x', 'z', 'regionId', 'time', 'age_h',
  'hs_cm', 'hs24_cm', 'hs48_cm', 'hs72_cm', 'ta_c', 'wind_kmh', 'gust_kmh', 'windDir_deg', 'rh_pct',
];

/** A feed feature with the given measurement properties. */
function feature(props = {}, coordinates = [11.0, 47.5, 1500], id = 'test-1') {
  return {
    type: 'Feature',
    id,
    geometry: { type: 'Point', coordinates },
    properties: { name: 'Teststation', operator: 'Test', date: '2026-11-28T19:00:00.000Z', ...props },
  };
}
const collection = (...features) => ({ type: 'FeatureCollection', features });
const one = (props, coordinates, opts = {}) =>
  normalizeStations(collection(feature(props, coordinates)), { regions, now: NOW, ...opts })[0];

test('stations: the fixture normalizes to the contract shape without NaN or undefined', () => {
  const stations = normalizeStations(feed, { regions, now: NOW });
  assert.equal(stations.length, 276, 'features inside BBOX (the fixture is 0.1 deg wider)');
  for (const s of stations) {
    assert.deepEqual(Object.keys(s), KEYS);
    for (const [key, value] of Object.entries(s)) {
      const ok = value === null || typeof value === 'string' || Number.isFinite(value);
      assert.ok(ok, `${s.name}.${key} is ${value}`);
    }
    assert.ok(s.lon >= BBOX.west && s.lon <= BBOX.east && s.lat >= BBOX.south && s.lat <= BBOX.north);
    assert.equal(typeof s.id, 'string');
    assert.ok(s.id.length > 0);
    if (s.hs_cm !== null) assert.ok(s.hs_cm >= 0 && s.hs_cm < 1500);
    if (s.rh_pct !== null) assert.ok(s.rh_pct >= 0 && s.rh_pct <= 100);
    if (s.windDir_deg !== null) assert.ok(s.windDir_deg >= 0 && s.windDir_deg < 360);
    if (s.age_h !== null) assert.ok(s.age_h >= 0);
  }
  assert.equal(new Set(stations.map((s) => s.id)).size, stations.length, 'ids are unique');
  assert.equal(stations.filter((s) => s.hs_cm !== null).length, 125);
});

test('stations: units are converted (m -> cm, K -> degC, m/s -> km/h, fraction -> %)', () => {
  const stations = normalizeStations(feed, { regions, now: NOW });
  const zugspitzplatt = stations.find((s) => s.name === 'Zugspitzplatt');
  // Feed: HS 0.46, HSD_24 -0.02, HSD_48 -0.12, HSD_72 -0.02, TA 267.1, VW 1.8, VW_MAX 3.7, DW 260, RH 0.28
  // LWD Bayern's own API at the same time: HS 46.3 cm, TL -6.0 degC.
  assert.deepEqual(zugspitzplatt, {
    id: '02e2bff9-f15c-4416-99fd-dcfbbd6a113a',
    name: 'Zugspitzplatt',
    operator: 'LWD Bayern',
    lon: zugspitzplatt.lon,
    lat: zugspitzplatt.lat,
    ele_m: 2250,
    x: zugspitzplatt.x,
    z: zugspitzplatt.z,
    regionId: 'DE-BY-30',
    time: '2026-11-28T19:20:00Z',
    age_h: 0.55,
    hs_cm: 46,
    hs24_cm: -2,
    hs48_cm: -12,
    hs72_cm: -2,
    ta_c: zugspitzplatt.ta_c,
    wind_kmh: 6.5,
    gust_kmh: 13.3,
    windDir_deg: 260,
    rh_pct: 28,
  });
  assert.ok(Math.abs(zugspitzplatt.ta_c - (267.1 - 273.15)) <= 0.05 + 1e-9);
  const [x, z] = toModel(zugspitzplatt.lon, zugspitzplatt.lat);
  assert.ok(Math.abs(zugspitzplatt.x - x) < 0.1 && Math.abs(zugspitzplatt.z - z) < 0.1);

  const brauneck = stations.find((s) => s.name === 'Brauneck Windstation');
  assert.equal(brauneck.wind_kmh, 27); // 7.5 m/s
  assert.equal(brauneck.gust_kmh, 41); // 11.4 m/s
  assert.equal(brauneck.windDir_deg, 179);
  assert.equal(brauneck.hs_cm, null, 'a wind station has no snow depth');
});

test('stations: the region comes from the polygons, not from the feed', () => {
  const stations = normalizeStations(feed, { regions, now: NOW });
  const byName = (name) => stations.find((s) => s.name === name);
  assert.equal(byName('Schwarzenberg').regionId, 'DE-BY-12'); // feed: retired DE-BY-10
  assert.equal(byName('Wendelstein').regionId, 'DE-BY-43'); // feed: retired DE-BY-40
  assert.equal(byName('Ammerwald').regionId, 'DE-BY-20'); // feed: a Tyrolean region
  assert.equal(byName('Seegrube').regionId, null); // above Innsbruck
  assert.equal(byName('Duerrnbachhorn').regionId, null); // LWD Bayern station just across the border

  const perRegion = {};
  for (const s of stations) if (s.regionId && s.hs_cm !== null) perRegion[s.regionId] = (perRegion[s.regionId] ?? 0) + 1;
  assert.deepEqual(perRegion, {
    'DE-BY-12': 3, 'DE-BY-20': 3, 'DE-BY-30': 6, 'DE-BY-41': 2, 'DE-BY-42': 1, 'DE-BY-43': 1, 'DE-BY-51': 1, 'DE-BY-60': 4,
  }, 'DE-BY-11 and DE-BY-52 have no snow station');
  assert.equal(stations.filter((s) => s.regionId).length, 37);
});

test('stations: properties missing in the feed become null', () => {
  const stations = normalizeStations(feed, { regions, now: NOW });
  const bare = stations.find((s) => s.name === 'Tegelberg Niederschlag'); // only name, operator, date
  for (const key of ['hs_cm', 'hs24_cm', 'hs48_cm', 'hs72_cm', 'ta_c', 'wind_kmh', 'gust_kmh', 'windDir_deg', 'rh_pct']) {
    assert.equal(bare[key], null, key);
  }
  assert.equal(bare.time, '2026-11-28T19:20:00Z');

  const empty = one({});
  assert.equal(empty.hs_cm, null);
  assert.equal(empty.ta_c, null);
  assert.equal(empty.wind_kmh, null);
  // explicit nulls and non-numbers are treated like missing values
  const odd = one({ HS: null, TA: 'cold', VW: NaN, RH: undefined, DW: Infinity });
  assert.deepEqual([odd.hs_cm, odd.ta_c, odd.wind_kmh, odd.rh_pct, odd.windDir_deg], [null, null, null, null, null]);
});

test('stations: implausible values are dropped, sensor noise around zero is clamped', () => {
  assert.equal(one({ HS: 0 }).hs_cm, 0);
  assert.equal(one({ HS: -0.02 }).hs_cm, 0, 'slightly negative depth is zero');
  assert.ok(Object.is(one({ HS: -0.001 }).hs_cm, 0), 'no negative zero');
  assert.equal(one({ HS: -7.77 }).hs_cm, null, 'seen in the feed: broken sensor');
  assert.equal(one({ HS: 20 }).hs_cm, null);
  assert.equal(one({ HS: 0.559 }).hs_cm, 55.9);
  assert.equal(one({ HSD_24: 0.178 }).hs24_cm, 17.8);
  assert.equal(one({ HSD_48: -1.31 }).hs48_cm, -131);
  assert.equal(one({ HSD_72: 30 }).hs72_cm, null);
  assert.ok(Object.is(one({ HSD_24: -0.0001 }).hs24_cm, 0), 'no negative zero');
  assert.equal(one({ TA: 273.15 }).ta_c, 0);
  assert.equal(one({ TA: -5 }).ta_c, null, 'not Kelvin');
  assert.equal(one({ RH: 1.003 }).rh_pct, 100);
  assert.equal(one({ RH: 0.846 }).rh_pct, 85);
  assert.equal(one({ RH: 84 }).rh_pct, null, 'not a fraction');
  assert.equal(one({ VW: 10, VW_MAX: 20 }).wind_kmh, 36);
  assert.equal(one({ VW: 10, VW_MAX: 20 }).gust_kmh, 72);
  assert.equal(one({ VW: -1 }).wind_kmh, null);
  assert.equal(one({ DW: 360 }).windDir_deg, 0);
  assert.equal(one({ DW: 147.738 }).windDir_deg, 148);
  assert.equal(one({ DW: 400 }).windDir_deg, null);
});

test('stations: time and age', () => {
  const at = (date, now) => normalizeStations(collection(feature({ date })), { regions, now: new Date(now) })[0];
  const fresh = at('2026-11-28T19:20:00.000Z', '2026-11-28T19:53:00Z');
  assert.equal(fresh.time, '2026-11-28T19:20:00Z');
  assert.equal(fresh.age_h, 0.55);
  assert.equal(at('2026-11-28T12:00:00.000Z', '2026-11-28T19:30:00Z').age_h, 7.5);
  assert.equal(at('2026-11-28T20:40:00.000Z', '2026-11-28T19:53:00Z').age_h, 0, 'a timestamp ahead of the clock is not negative');

  const undated = normalizeStations(collection({ ...feature(), properties: { name: 'No date', operator: 'Test', HS: 0.5 } }), { regions, now: NOW })[0];
  assert.equal(undated.time, null);
  assert.equal(undated.age_h, null);
  assert.equal(undated.hs_cm, 50, 'the reading is kept; the snow model skips it');
  assert.equal(at('yesterday', '2026-11-28T19:53:00Z').time, null);
});

test('stations: elevation, box and malformed features', () => {
  assert.equal(one({}, [11, 47.5, 868.3]).ele_m, 868.3);
  assert.equal(one({ altitude: 1234 }, [11, 47.5]).ele_m, 1234, 'two-dimensional point with an altitude property');
  assert.equal(one({}, [11, 47.5]).ele_m, null);

  const inside = feature({}, [11, 47.5, 1000], 'in');
  const outside = feature({}, [11, 47.95, 1000], 'out'); // inside the fixture margin, outside BBOX
  const fc = collection(
    inside, outside,
    null, {}, { type: 'Feature', id: 'no-geom', geometry: null, properties: { name: 'x' } },
    { type: 'Feature', id: 'line', geometry: { type: 'LineString', coordinates: [[11, 47.5], [11.1, 47.5]] }, properties: {} },
    feature({}, [NaN, 47.5, 1000], 'nan'), feature({}, ['11', '47.5', 1000], 'strings'),
    { type: 'Feature', id: 'no-props', geometry: { type: 'Point', coordinates: [11.2, 47.5, 900] } },
  );
  const stations = normalizeStations(fc, { regions, now: NOW });
  assert.deepEqual(stations.map((s) => s.id), ['in', 'no-props']);
  assert.equal(stations[1].name, '');
  assert.equal(stations[1].operator, '');
  const wide = normalizeStations(fc, { regions, now: NOW, box: { west: 9, east: 14, south: 47, north: 48 } });
  assert.deepEqual(wide.map((s) => s.id), ['in', 'out', 'no-props']);

  for (const garbage of [null, undefined, {}, { features: 'no' }, [], 'text']) {
    assert.deepEqual(normalizeStations(garbage, { regions, now: NOW }), []);
  }
  assert.equal(normalizeStations(collection(inside)).length, 1, 'options are optional');
  assert.equal(normalizeStations(collection(inside))[0].regionId, null);
});

test('stations: a missing id falls back to a stable key', () => {
  const f = feature({ shortName: 'ABCD1' });
  delete f.id;
  assert.equal(normalizeStations(collection(f), { regions, now: NOW })[0].id, 'ABCD1');
  const g = feature({ name: 'Nameless Alm' }, [11.25, 47.5, 1500]);
  delete g.id;
  assert.equal(normalizeStations(collection(g), { regions, now: NOW })[0].id, 'Test:Nameless Alm:11.25000,47.50000');
});

test('stations: dedupeStations drops the same sensor listed under two operators', () => {
  const stations = normalizeStations(feed, { regions, now: NOW });
  const snow = stations.filter((s) => s.hs_cm !== null);
  const unique = dedupeStations(snow);
  // Eight pairs inside BBOX sit within 11 m of each other at the same elevation with the same reading
  // (Seegrube, Grubigstein, Wiedersberger Horn, Hasseck, Lichtenberg, Magdeburger Huette, Wiesjoch, Linderspitze).
  assert.equal(snow.length - unique.length, 8);
  const linderspitze = unique.filter((s) => s.name.startsWith('Linderspitze'));
  assert.deepEqual(linderspitze.map((s) => s.name), ['Linderspitze Schneestation'], 'the record with more measurements wins');
  assert.ok(unique.some((s) => s.name === 'Reiteralpe Schneestation') && unique.some((s) => s.name === 'Wartsteinhuette Schneestation'),
    'two real stations 278 m apart stay');
  assert.deepEqual(dedupeStations(unique), unique, 'idempotent');
  assert.deepEqual(dedupeStations([]), []);

  const a = one({ HS: 0.3 }, [11, 47.5, 1500]);
  const b = { ...one({ HS: 0.3, TA: 270 }, [11.0001, 47.5, 1504]), id: 'twin' };
  const c = { ...one({ HS: 0.3 }, [11.0001, 47.5, 1560]), id: 'higher' };
  assert.deepEqual(dedupeStations([a, b, c]).map((s) => s.id), ['twin', 'higher']);
  assert.deepEqual(dedupeStations([a, { ...b, ele_m: null }]).map((s) => s.id), ['test-1', 'twin'], 'unknown elevation is never merged');
});
