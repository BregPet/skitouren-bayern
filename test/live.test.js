import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createCache, memoryStore, indexedDbStore } from '../src/live/cache.js';
import { createSource, bulletinUrl, STATIONS_URL, TTL, WEATHER_CHUNK } from '../src/live/source.js';
import { weatherUrl, normalizeWeather, summarizeWeather } from '../src/domain/weather.js';
import { BBOX } from '../src/geo/mercator.js';

const root = resolve(import.meta.dirname, '..');
const MIN = 60_000;
const T0 = Date.parse('2026-11-28T20:00:00Z');

/** Clock that only moves when the test says so. */
function clock(start = T0) {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms), iso: () => new Date(t).toISOString() };
}

/** Loader that counts its runs and returns `run 1`, `run 2`, ... or fails while `fail` is set. */
function counter() {
  const state = { runs: 0, fail: null };
  state.load = async () => {
    state.runs += 1;
    if (state.fail) throw new Error(state.fail);
    return `run ${state.runs}`;
  };
  return state;
}

// --- cache ----------------------------------------------------------------------------------------------------

test('cache: a fresh entry is served without calling the loader', async () => {
  const time = clock();
  const cache = createCache(memoryStore(), { now: time.now });
  const loader = counter();
  assert.deepEqual(await cache.cached('k', 15 * MIN, loader.load), {
    value: 'run 1', fetchedAt: '2026-11-28T20:00:00.000Z', stale: false, error: null,
  });
  time.advance(14 * MIN);
  assert.deepEqual(await cache.cached('k', 15 * MIN, loader.load), {
    value: 'run 1', fetchedAt: '2026-11-28T20:00:00.000Z', stale: false, error: null,
  });
  assert.equal(loader.runs, 1);
});

test('cache: after the TTL and with force the loader runs again', async () => {
  const time = clock();
  const cache = createCache(memoryStore(), { now: time.now });
  const loader = counter();
  await cache.cached('k', 15 * MIN, loader.load);
  time.advance(15 * MIN);
  const second = await cache.cached('k', 15 * MIN, loader.load);
  assert.equal(second.value, 'run 2');
  assert.equal(second.fetchedAt, '2026-11-28T20:15:00.000Z');
  time.advance(MIN);
  const forced = await cache.cached('k', 15 * MIN, loader.load, { force: true });
  assert.equal(forced.value, 'run 3');
  assert.equal(forced.fetchedAt, '2026-11-28T20:16:00.000Z');
  assert.equal((await cache.cached('k', 15 * MIN, loader.load)).value, 'run 3', 'the forced result is the new entry');
  assert.equal(loader.runs, 3);
});

test('cache: keys are independent', async () => {
  const cache = createCache(memoryStore(), { now: clock().now });
  assert.equal((await cache.cached('a', MIN, async () => 'A')).value, 'A');
  assert.equal((await cache.cached('b', MIN, async () => 'B')).value, 'B');
  assert.equal((await cache.cached('a', MIN, async () => 'other')).value, 'A');
});

test('cache: a failed refresh returns the old entry as stale, without one it rethrows', async () => {
  const time = clock();
  const cache = createCache(memoryStore(), { now: time.now });
  const loader = counter();
  loader.fail = 'offline';
  await assert.rejects(cache.cached('k', 15 * MIN, loader.load), /offline/);

  loader.fail = null;
  await cache.cached('k', 15 * MIN, loader.load); // run 2 succeeds
  time.advance(20 * MIN);
  loader.fail = 'HTTP 503';
  assert.deepEqual(await cache.cached('k', 15 * MIN, loader.load), {
    value: 'run 2', fetchedAt: '2026-11-28T20:00:00.000Z', stale: true, error: 'HTTP 503',
  });
  // The stale entry keeps its age, so the next call tries again.
  loader.fail = null;
  const recovered = await cache.cached('k', 15 * MIN, loader.load);
  assert.deepEqual(recovered, { value: 'run 4', fetchedAt: '2026-11-28T20:20:00.000Z', stale: false, error: null });
  // A forced refresh of a still fresh entry falls back to it as well.
  loader.fail = 'timeout';
  const forced = await cache.cached('k', 15 * MIN, loader.load, { force: true });
  assert.deepEqual(forced, { value: 'run 4', fetchedAt: '2026-11-28T20:20:00.000Z', stale: true, error: 'timeout' });
});

test('cache: concurrent calls for the same key share one loader run', async () => {
  const cache = createCache(memoryStore(), { now: clock().now });
  let runs = 0;
  let release;
  const gate = new Promise((done) => (release = done));
  const loader = async () => {
    const run = ++runs;
    await gate;
    return `run ${run}`;
  };
  const calls = [cache.cached('k', MIN, loader), cache.cached('k', MIN, loader), cache.cached('k', MIN, loader, { force: true })];
  const other = cache.cached('other', MIN, loader);
  release();
  const results = await Promise.all(calls);
  assert.deepEqual(results.map((r) => r.value), ['run 1', 'run 1', 'run 1']);
  assert.equal((await other).value, 'run 2');
  assert.equal(runs, 2, 'one run per key');
  // Once it has finished, a forced call starts a new run.
  assert.equal((await cache.cached('k', MIN, loader, { force: true })).value, 'run 3');
});

test('cache: the TTL can depend on the stored value', async () => {
  const time = clock();
  const cache = createCache(memoryStore(), { now: time.now });
  let next = { missing: true };
  let runs = 0;
  const loader = async () => {
    runs += 1;
    return next;
  };
  const ttl = (value) => (value.missing ? 5 * MIN : 15 * MIN);
  await cache.cached('k', ttl, loader);
  time.advance(4 * MIN);
  await cache.cached('k', ttl, loader);
  assert.equal(runs, 1, 'a missing answer is fresh for 5 minutes');
  time.advance(MIN);
  next = { missing: false };
  await cache.cached('k', ttl, loader);
  assert.equal(runs, 2);
  time.advance(14 * MIN);
  await cache.cached('k', ttl, loader);
  assert.equal(runs, 2, 'a real answer is fresh for 15 minutes');
});

test('cache: a broken store never breaks a call', async () => {
  const broken = {
    get: async () => {
      throw new Error('store read failed');
    },
    set: async () => {
      throw new Error('quota exceeded');
    },
    clear: async () => {
      throw new Error('store clear failed');
    },
  };
  const cache = createCache(broken, { now: clock().now });
  const loader = counter();
  assert.equal((await cache.cached('k', MIN, loader.load)).value, 'run 1');
  assert.equal((await cache.cached('k', MIN, loader.load)).value, 'run 2', 'nothing is cached, but the call works');
  await cache.clear();

  // Entries of an unknown shape (older app version) count as absent.
  const odd = memoryStore();
  await odd.set('k', { payload: 'old format' });
  await odd.set('j', { value: 'x', fetchedAt: 'not a date' });
  const tolerant = createCache(odd, { now: clock().now });
  assert.equal((await tolerant.cached('k', MIN, async () => 'new')).value, 'new');
  assert.equal((await tolerant.cached('j', MIN, async () => 'new')).value, 'new');
});

test('cache: clear() empties the store', async () => {
  const cache = createCache(memoryStore(), { now: clock().now });
  const loader = counter();
  await cache.cached('k', MIN, loader.load);
  await cache.clear();
  assert.equal((await cache.cached('k', MIN, loader.load)).value, 'run 2');
});

test('cache: without arguments it works in Node on the memory store', async () => {
  const cache = createCache();
  const first = await cache.cached('k', MIN, async () => 1);
  assert.equal(first.value, 1);
  assert.ok(Math.abs(Date.parse(first.fetchedAt) - Date.now()) < 5000);
  assert.equal((await cache.cached('k', MIN, async () => 2)).value, 1);
});

/** Smallest IndexedDB stand-in that fires the events indexedDbStore listens to. */
function fakeIndexedDb({ throwOnOpen = false, failOpen = false, failWrites = false } = {}) {
  const databases = new Map();
  const later = (fn) => queueMicrotask(fn);
  return {
    databases,
    open(name) {
      if (throwOnOpen) throw new Error('SecurityError');
      const request = {};
      later(() => {
        if (failOpen) {
          request.error = new Error('InvalidStateError');
          request.onerror?.();
          return;
        }
        const fresh = !databases.has(name);
        request.result = {
          createObjectStore: (store) => databases.set(name, new Map([[store, new Map()]])),
          transaction(store, mode) {
            const records = databases.get(name).get(store);
            const tx = { error: null };
            const finish = (req, fn) => {
              later(() => {
                if (mode === 'readwrite' && failWrites) {
                  tx.error = new Error('QuotaExceededError');
                  tx.onabort?.();
                  return;
                }
                req.result = fn();
                tx.oncomplete?.();
              });
              return req;
            };
            tx.objectStore = () => ({
              get: (key) => finish({}, () => structuredClone(records.get(key))),
              put: (value, key) => finish({}, () => void records.set(key, structuredClone(value))),
              clear: () => finish({}, () => void records.clear()),
            });
            return tx;
          },
        };
        if (fresh) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
}

test('indexedDbStore: reads and writes through IndexedDB and survives a new store object', async () => {
  const factory = fakeIndexedDb();
  const store = indexedDbStore('test-db', { factory });
  assert.equal(await store.get('k'), undefined);
  await store.set('k', { value: { a: 1 }, fetchedAt: '2026-11-28T20:00:00.000Z' });
  assert.deepEqual(await store.get('k'), { value: { a: 1 }, fetchedAt: '2026-11-28T20:00:00.000Z' });
  // A second store on the same database (the next page load) sees the entry.
  const reopened = indexedDbStore('test-db', { factory });
  assert.deepEqual(await reopened.get('k'), { value: { a: 1 }, fetchedAt: '2026-11-28T20:00:00.000Z' });
  await reopened.clear();
  assert.equal(await indexedDbStore('test-db', { factory }).get('k'), undefined);

  // Through the cache: the entry written by one cache is fresh for the next one.
  const time = clock();
  await createCache(indexedDbStore('cache-db', { factory }), { now: time.now }).cached('k', MIN, async () => 'first');
  const next = createCache(indexedDbStore('cache-db', { factory }), { now: time.now });
  assert.equal((await next.cached('k', MIN, async () => 'second')).value, 'first');
});

test('indexedDbStore: falls back to memory when IndexedDB is missing, throws or rejects writes', async () => {
  const entry = { value: 1, fetchedAt: '2026-11-28T20:00:00.000Z' };
  const factories = {
    missing: undefined, // Node, very old browsers
    'throws on open': fakeIndexedDb({ throwOnOpen: true }),
    'open fails': fakeIndexedDb({ failOpen: true }), // private windows
    'writes fail': fakeIndexedDb({ failWrites: true }), // quota
  };
  for (const [label, factory] of Object.entries(factories)) {
    const store = indexedDbStore('test-db', { factory });
    assert.equal(await store.get('k'), undefined, label);
    await store.set('k', entry);
    assert.deepEqual(await store.get('k'), entry, label);
    await store.clear();
    assert.equal(await store.get('k'), undefined, label);
  }
});

// --- source: helpers ------------------------------------------------------------------------------------------

const json = (body, { status = 200, type = 'application/json' } = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });
const notFound = () => new Response('404 Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });

/** fetch stand-in: `route(url)` returns a Response or throws; records every URL and the peak of parallel calls. */
function fakeFetch(route) {
  const net = { calls: [], peak: 0, active: 0 };
  net.fetchImpl = async (url) => {
    net.calls.push(String(url));
    net.active += 1;
    net.peak = Math.max(net.peak, net.active);
    try {
      await new Promise((done) => setImmediate(done)); // lets parallel calls overlap
      return await route(String(url));
    } finally {
      net.active -= 1;
    }
  };
  return net;
}

/** A live source on the memory cache with a test clock. */
function liveSource(route, options = {}) {
  const time = clock();
  const net = fakeFetch(route);
  const source = createSource({ fetchImpl: net.fetchImpl, cache: createCache(memoryStore(), { now: time.now }), ...options });
  return { source, net, time };
}

const CAAML = { bulletins: [{ bulletinID: 'b1', regions: [{ regionID: 'DE-BY-30' }] }] };
const FEED = { type: 'FeatureCollection', features: [] };

/** Open-Meteo stand-in: one location per requested point, an object for a single point. */
function meteo(url) {
  const q = new URL(url).searchParams;
  const lat = q.get('latitude').split(',').map(Number);
  const lon = q.get('longitude').split(',').map(Number);
  const ele = q.get('elevation').split(',').map(Number);
  const locations = lat.map((_, i) => ({ latitude: lat[i], longitude: lon[i], elevation: ele[i], hourly: { time: [0] } }));
  return json(locations.length === 1 ? locations[0] : locations);
}

const manyPoints = (n) =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i}`, lat: 47.2 + i / 1000, lon: 10 + i / 100, ele_m: 1000 + i }));

// --- source: live ---------------------------------------------------------------------------------------------

test('source: URLs of the live feeds', () => {
  assert.equal(bulletinUrl(), 'https://static.de-by.lawinen-warnung.eu/bulletins/latest/DE-BY_de_CAAMLv6.json');
  assert.equal(
    bulletinUrl('2026-02-15'),
    'https://static.de-by.lawinen-warnung.eu/bulletins/2026-02-15/2026-02-15_DE-BY_de_CAAMLv6.json',
  );
  assert.equal(STATIONS_URL, 'https://static.avalanche.report/eaws_weather_stations/linea.geojson');
  assert.deepEqual(TTL, { bulletin: 15 * MIN, bulletinMissing: 5 * MIN, stations: 15 * MIN, weather: 60 * MIN });
  assert.equal(WEATHER_CHUNK, 50);
});

test('source: latest bulletin is fetched once and cached for 15 minutes', async () => {
  const { source, net, time } = liveSource(() => json(CAAML));
  const first = await source.bulletin();
  assert.deepEqual(first, {
    value: CAAML, fetchedAt: '2026-11-28T20:00:00.000Z', stale: false, error: null,
    url: 'https://static.de-by.lawinen-warnung.eu/bulletins/latest/DE-BY_de_CAAMLv6.json', missing: false, archive: false,
  });
  time.advance(14 * MIN);
  await source.bulletin();
  assert.equal(net.calls.length, 1);
  time.advance(MIN);
  await source.bulletin();
  assert.equal(net.calls.length, 2);
  await source.bulletin({ force: true });
  assert.equal(net.calls.length, 3);
  assert.deepEqual(new Set(net.calls), new Set([bulletinUrl()]));
});

test('source: a date selects the archive bulletin and sets the archive flag', async () => {
  const { source, net } = liveSource(() => json(CAAML), { datum: '2026-02-15' });
  const result = await source.bulletin();
  assert.equal(result.url, 'https://static.de-by.lawinen-warnung.eu/bulletins/2026-02-15/2026-02-15_DE-BY_de_CAAMLv6.json');
  assert.equal(result.archive, true);
  assert.equal(result.missing, false);
  assert.deepEqual(result.value, CAAML);
  assert.deepEqual(net.calls, [result.url]);
});

test('source: HTTP 404 is a normal bulletin answer out of season and is cached only briefly', async () => {
  let answer = notFound;
  const { source, net, time } = liveSource(() => answer());
  const first = await source.bulletin();
  assert.deepEqual(first, {
    value: null, fetchedAt: '2026-11-28T20:00:00.000Z', stale: false, error: null,
    url: bulletinUrl(), missing: true, archive: false,
  });
  time.advance(4 * MIN);
  assert.equal((await source.bulletin()).missing, true);
  assert.equal(net.calls.length, 1, 'no second request within 5 minutes');
  // The season starts: after 5 minutes the bulletin is asked for again and found.
  time.advance(MIN);
  answer = () => json(CAAML);
  const found = await source.bulletin();
  assert.equal(net.calls.length, 2);
  assert.equal(found.missing, false);
  assert.deepEqual(found.value, CAAML);
});

test('source: a bulletin that vanishes later is reported as missing, not as stale', async () => {
  let answer = () => json(CAAML);
  const { source, time } = liveSource(() => answer());
  await source.bulletin();
  time.advance(20 * MIN);
  answer = notFound;
  const gone = await source.bulletin();
  assert.equal(gone.value, null);
  assert.equal(gone.missing, true);
  assert.equal(gone.stale, false);
});

test('source: stations are cached for 15 minutes', async () => {
  const { source, net, time } = liveSource(() => json(FEED, { type: 'application/geo+json' }));
  const first = await source.stations();
  assert.deepEqual(first, {
    value: FEED, fetchedAt: '2026-11-28T20:00:00.000Z', stale: false, error: null,
    url: 'https://static.avalanche.report/eaws_weather_stations/linea.geojson', missing: false,
  });
  time.advance(14 * MIN);
  await source.stations();
  assert.equal(net.calls.length, 1);
  time.advance(MIN);
  await source.stations();
  await source.stations({ force: true });
  assert.deepEqual(net.calls, [STATIONS_URL, STATIONS_URL, STATIONS_URL]);
});

test('source: a failed refresh falls back to the last good answer and says so', async () => {
  let answer = () => json(FEED);
  const { source, time } = liveSource(() => answer());
  await source.stations();
  await source.bulletin();
  time.advance(30 * MIN);

  answer = () => json({ message: 'down' }, { status: 503 });
  const stations = await source.stations();
  assert.deepEqual(stations.value, FEED);
  assert.equal(stations.stale, true);
  assert.equal(stations.fetchedAt, '2026-11-28T20:00:00.000Z');
  assert.match(stations.error, /HTTP 503/);
  assert.match(stations.error, /static\.avalanche\.report/);

  answer = () => {
    throw new TypeError('fetch failed');
  };
  const bulletin = await source.bulletin();
  assert.deepEqual(bulletin.value, FEED);
  assert.equal(bulletin.stale, true);
  assert.equal(bulletin.error, 'fetch failed');

  answer = () => new Response('<html>maintenance</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const html = await source.stations({ force: true });
  assert.equal(html.stale, true, 'a body that is not JSON counts as a failure');
  assert.deepEqual(html.value, FEED);
});

test('source: a failure without an earlier answer resolves with value null and the error', async () => {
  const { source } = liveSource(() => {
    throw new TypeError('fetch failed');
  });
  const expected = { value: null, fetchedAt: null, stale: false, error: 'fetch failed', missing: false };
  assert.deepEqual(await source.stations(), { ...expected, url: STATIONS_URL });
  assert.deepEqual(await source.bulletin(), { ...expected, url: bulletinUrl(), archive: false });
  const points = manyPoints(2);
  assert.deepEqual(await source.weather(points), { ...expected, url: weatherUrl(points), urls: [weatherUrl(points)] });
});

test('source: weather is chunked to 50 points per request and merged back in point order', async () => {
  const points = manyPoints(101); // 50 + 50 + 1: the last answer is a single object
  const { source, net } = liveSource(meteo);
  const result = await source.weather(points);
  assert.deepEqual(net.calls, [weatherUrl(points.slice(0, 50)), weatherUrl(points.slice(50, 100)), weatherUrl(points.slice(100))]);
  assert.ok(net.peak <= 4, `at most 4 requests in parallel, saw ${net.peak}`);
  assert.equal(Array.isArray(result.value), true);
  assert.equal(result.value.length, 101);
  assert.deepEqual(result.value.map((location) => location.elevation), points.map((p) => p.ele_m));
  assert.deepEqual(result.value.map((location) => location.latitude), points.map((p) => Number(p.lat.toFixed(4))));
  assert.equal(result.url, net.calls[0]);
  assert.deepEqual(result.urls, net.calls);
  assert.equal(result.stale, false);
  assert.equal(result.error, null);
  assert.equal(result.missing, false);
  assert.equal(result.fetchedAt, '2026-11-28T20:00:00.000Z');
  // The merged payload goes straight into normalizeWeather.
  const weather = normalizeWeather(result.value, points);
  assert.deepEqual(Object.keys(weather), points.map((p) => p.id));
  assert.deepEqual(weather.p100.time, [0]);
});

test('source: one point gives a one-element list, no points give an empty list without a request', async () => {
  const { source, net } = liveSource(meteo);
  const [point] = manyPoints(1);
  const single = await source.weather([point]);
  assert.deepEqual(single.value, [{ latitude: 47.2, longitude: 10, elevation: 1000, hourly: { time: [0] } }]);
  const none = await source.weather([]);
  assert.deepEqual(none, { value: [], fetchedAt: null, stale: false, error: null, url: null, urls: [], missing: false });
  assert.equal(net.calls.length, 1);
});

test('source: weather is cached for 60 minutes per chunk', async () => {
  const points = manyPoints(60);
  const { source, net, time } = liveSource(meteo);
  await source.weather(points);
  assert.equal(net.calls.length, 2);
  time.advance(59 * MIN);
  await source.weather(points);
  assert.equal(net.calls.length, 2);
  // Another second chunk: only that request is new.
  const changed = [...points.slice(0, 50), ...manyPoints(70).slice(60)];
  const result = await source.weather(changed);
  assert.deepEqual(net.calls.slice(2), [weatherUrl(changed.slice(50))]);
  assert.equal(result.fetchedAt, '2026-11-28T20:00:00.000Z', 'the age of the oldest chunk');
  time.advance(MIN);
  await source.weather(changed);
  assert.equal(net.calls.length, 4, 'the first chunk expired after 60 minutes, the newer second one is still fresh');
  await source.weather(changed, { force: true });
  assert.equal(net.calls.length, 6);
});

test('source: a failed weather chunk is stale if cached, otherwise its points are null', async () => {
  const points = manyPoints(60);
  let down = false;
  const { source, time } = liveSource((url) => (down ? json({ error: true, reason: 'Too many requests' }, { status: 429 }) : meteo(url)));
  await source.weather(points.slice(0, 50)); // only the first chunk is cached
  time.advance(61 * MIN);
  down = true;
  const result = await source.weather(points);
  assert.equal(result.stale, true);
  assert.match(result.error, /HTTP 429/);
  assert.match(result.error, /Too many requests/, 'the reason from the Open-Meteo error body is passed on');
  assert.equal(result.value.length, 60);
  assert.deepEqual(result.value.slice(0, 50).map((location) => location.elevation), points.slice(0, 50).map((p) => p.ele_m));
  assert.deepEqual(result.value.slice(50), new Array(10).fill(null));
  assert.equal(result.fetchedAt, '2026-11-28T20:00:00.000Z');
  assert.deepEqual(normalizeWeather(result.value, points).p55.time, [], 'a null location normalises to an empty series');
});

test('source: bad options are refused when the source is created', () => {
  const fetchImpl = async () => json({});
  assert.throws(() => createSource({ fetchImpl, datum: '15.02.2026' }), /datum/);
  assert.throws(() => createSource({ fetchImpl, datum: '2026-02-15/../x' }), /datum/);
  assert.throws(() => createSource({ fetchImpl, mode: 'demo' }), /mode/);
  assert.throws(() => createSource({ fetchImpl, mode: 'fixture', base: 'http://app.test/data/' }), /fixture/);
  assert.throws(() => createSource({ fetchImpl, mode: 'fixture', fixture: '../secret', base: 'http://app.test/data/' }), /fixture/);
  assert.throws(() => createSource({ fetchImpl, mode: 'fixture', fixture: 'demo' }), /base/, 'no document in Node: base is required');
});

// --- source: fixture mode -------------------------------------------------------------------------------------

const BASE = 'http://app.test/data/';
const DIR = `${BASE}fixtures/demo/`;
const FIXTURE_WEATHER = [
  { latitude: 47.5, longitude: 10.3, hourly: { time: [1] } },
  { latitude: 47.6, longitude: 11.9, hourly: { time: [2] } },
  { latitude: 47.6, longitude: 12.9, hourly: { time: [3] } },
];
const FIXTURE_META = {
  files: {
    'bulletin.json': { fetchedAt: '2026-11-28T20:40:00.000Z' },
    'stations.json': { fetchedAt: '2026-11-28T20:41:00.000Z' },
    'weather.json': { fetchedAt: '2026-11-28T20:42:00.000Z' },
  },
};

function fixtureSource(files, options = {}) {
  const net = fakeFetch((url) => {
    const name = url.startsWith(DIR) ? url.slice(DIR.length) : null;
    if (name === null) throw new Error(`fixture mode must not request ${url}`);
    return name in files ? files[name]() : notFound();
  });
  // A cache that fails on use proves that fixtures stay out of the persistent cache.
  const cache = {
    cached: async () => {
      throw new Error('fixture mode must not use the cache');
    },
    clear: async () => {},
  };
  const source = createSource({ mode: 'fixture', fixture: 'demo', base: BASE, fetchImpl: net.fetchImpl, cache, ...options });
  return { source, net };
}

test('source: fixture mode reads the three files next to the page and never the live hosts', async () => {
  const { source, net } = fixtureSource({
    'bulletin.json': () => json(CAAML),
    'stations.json': () => json(FEED),
    'weather.json': () => json(FIXTURE_WEATHER),
    'meta.json': () => json(FIXTURE_META),
  });
  assert.deepEqual(await source.bulletin(), {
    value: CAAML, fetchedAt: '2026-11-28T20:40:00.000Z', stale: false, error: null,
    url: `${DIR}bulletin.json`, missing: false, archive: true,
  });
  assert.deepEqual(await source.stations(), {
    value: FEED, fetchedAt: '2026-11-28T20:41:00.000Z', stale: false, error: null, url: `${DIR}stations.json`, missing: false,
  });
  const weather = await source.weather([{ id: 'a', lat: 47.61, lon: 11.88, ele_m: 1500 }]);
  assert.deepEqual(weather, {
    value: [FIXTURE_WEATHER[1]], fetchedAt: '2026-11-28T20:42:00.000Z', stale: false, error: null,
    url: `${DIR}weather.json`, urls: [`${DIR}weather.json`], missing: false,
  });
  assert.ok(net.calls.every((url) => url.startsWith(DIR)), net.calls.join('\n'));
  // Files are read once per source; force reads them again.
  const before = net.calls.length;
  await source.bulletin();
  await source.stations();
  await source.weather([{ id: 'a', lat: 47.61, lon: 11.88, ele_m: 1500 }]);
  assert.equal(net.calls.length, before);
  await source.bulletin({ force: true });
  assert.equal(net.calls.length, before + 1);
});

test('source: fixture weather answers every point with the nearest fixture location, in point order', async () => {
  const { source } = fixtureSource({ 'weather.json': () => json(FIXTURE_WEATHER) });
  const points = [
    { id: 'east', lat: 47.55, lon: 12.95, ele_m: 1800 },
    { id: 'west', lat: 47.45, lon: 10.2, ele_m: 2000 },
    { id: 'alsoEast', lat: 47.7, lon: 12.6, ele_m: 1200 },
    { id: 'middle', lat: 47.64, lon: 11.87, ele_m: 1884 },
  ];
  const result = await source.weather(points);
  assert.deepEqual(result.value.map((location) => location.hourly.time[0]), [3, 1, 3, 2]);
  assert.equal(result.fetchedAt, null, 'no meta.json: the age of the snapshot is unknown');
  assert.deepEqual(normalizeWeather(result.value, points).middle.time, [2]);
  // A single-point snapshot is one object.
  const single = fixtureSource({ 'weather.json': () => json(FIXTURE_WEATHER[0]) });
  assert.deepEqual((await single.source.weather(points)).value.map((location) => location.hourly.time[0]), [1, 1, 1, 1]);
  assert.deepEqual((await single.source.weather([])).value, []);
});

test('source: a missing fixture file resolves like a missing bulletin', async () => {
  const html = () => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const { source } = fixtureSource({
    'stations.json': html, // dev servers answer unknown paths with the page itself
    'weather.json': () => new Response('{ broken', { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  const missing = { value: null, fetchedAt: null, stale: false, error: null, missing: true };
  assert.deepEqual(await source.bulletin(), { ...missing, url: `${DIR}bulletin.json`, archive: true });
  assert.deepEqual(await source.stations(), { ...missing, url: `${DIR}stations.json` });
  const weather = await source.weather([{ id: 'a', lat: 47.6, lon: 11.9, ele_m: 1500 }]);
  assert.equal(weather.value, null);
  assert.equal(weather.missing, true);
  assert.equal(typeof weather.error, 'string', 'a file that is there but unreadable also says why');

  const offline = createSource({
    mode: 'fixture', fixture: 'demo', base: BASE,
    fetchImpl: async () => {
      throw new TypeError('fetch failed');
    },
  });
  assert.deepEqual(await offline.bulletin(), {
    value: null, fetchedAt: null, stale: false, error: 'fetch failed', url: `${DIR}bulletin.json`, missing: true, archive: true,
  });
});

test('source: base may come without a trailing slash', async () => {
  const net = fakeFetch(() => json(FEED));
  const source = createSource({ mode: 'fixture', fixture: 'demo', base: 'http://app.test/data', fetchImpl: net.fetchImpl });
  assert.equal((await source.stations()).url, `${DIR}stations.json`);
});

// --- the committed demo set -----------------------------------------------------------------------------------

test('demo set 2026-02-15: loads through fixture mode and normalises', async () => {
  const dir = resolve(root, 'public/data/fixtures/2026-02-15');
  const fetchImpl = async (url) => {
    const file = resolve(dir, String(url).slice('http://disk.test/data/fixtures/2026-02-15/'.length));
    if (!existsSync(file)) return notFound();
    return new Response(readFileSync(file), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const source = createSource({ mode: 'fixture', fixture: '2026-02-15', base: 'http://disk.test/data/', fetchImpl });
  const meta = JSON.parse(readFileSync(resolve(dir, 'meta.json'), 'utf8'));
  const points = JSON.parse(readFileSync(resolve(dir, 'points.json'), 'utf8'));

  const bulletin = await source.bulletin();
  assert.equal(bulletin.missing, false);
  assert.equal(bulletin.archive, true);
  assert.equal(bulletin.fetchedAt, meta.files['bulletin.json'].fetchedAt);
  assert.ok(bulletin.value.bulletins.length > 0);
  assert.ok(bulletin.value.bulletins.every((b) => b.validTime.endTime.startsWith('2026-02-15')), 'the bulletin of 15 Feb 2026');

  const stations = await source.stations();
  assert.equal(stations.value.type, 'FeatureCollection');
  assert.ok(stations.value.features.length > 100, `${stations.value.features.length} stations`);
  for (const feature of stations.value.features) {
    const [lon, lat] = feature.geometry.coordinates;
    assert.ok(lon >= BBOX.west - 0.1 && lon <= BBOX.east + 0.1 && lat >= BBOX.south - 0.1 && lat <= BBOX.north + 0.1, feature.id);
  }
  assert.equal(stations.value.features.length, meta.files['stations.json'].features);

  assert.deepEqual(points.map((p) => p.id), [
    'DE-BY-11', 'DE-BY-12', 'DE-BY-20', 'DE-BY-30', 'DE-BY-41', 'DE-BY-42', 'DE-BY-43', 'DE-BY-51', 'DE-BY-52', 'DE-BY-60',
  ]);
  assert.ok(points.every((p) => p.ele_m === 1600));
  const weather = await source.weather(points);
  assert.equal(weather.value.length, 10);
  const now = new Date(weather.fetchedAt);
  assert.ok(Number.isFinite(now.getTime()), 'the snapshot time is the clock for the demo set');
  const series = normalizeWeather(weather.value, points);
  for (const point of points) {
    assert.equal(series[point.id].time.length, 96, point.id);
    const summary = summarizeWeather(series[point.id], now);
    assert.notEqual(summary.current, null, point.id);
    assert.equal(summary.next48.hours, 48, point.id);
    assert.equal(summary.days.length, 3, point.id);
    assert.ok(Math.abs(weather.value[points.indexOf(point)].latitude - point.lat) < 0.05, `${point.id}: nearest location is its own`);
  }
});
