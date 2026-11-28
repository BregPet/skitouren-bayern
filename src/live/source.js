// The one place where live data enters the app: avalanche bulletin, station feed, weather.
// Returns raw payloads; the domain modules normalise them. `mode: 'fixture'` swaps the three feeds for a
// snapshot folder written by scripts/snapshot-live.mjs. No DOM at import time.

import { weatherUrl } from '../domain/weather.js';
import { createCache } from './cache.js';

const BULLETINS = 'https://static.de-by.lawinen-warnung.eu/bulletins/';
export const STATIONS_URL = 'https://static.avalanche.report/eaws_weather_stations/linea.geojson';

/** Latest bulletin, or the archived one of a validity day ('YYYY-MM-DD'). */
export const bulletinUrl = (datum = null) =>
  datum ? `${BULLETINS}${datum}/${datum}_DE-BY_de_CAAMLv6.json` : `${BULLETINS}latest/DE-BY_de_CAAMLv6.json`;

const MIN = 60_000;
/** Cache lifetimes in milliseconds. A missing bulletin (HTTP 404) is asked for again sooner. */
export const TTL = Object.freeze({ bulletin: 15 * MIN, bulletinMissing: 5 * MIN, stations: 15 * MIN, weather: 60 * MIN });
/** Most points in one Open-Meteo request. */
export const WEATHER_CHUNK = 50;
const TIMEOUT_MS = 20_000;

const messageOf = (error) => String(error?.message ?? error);

/**
 * @param {object} [opts]
 * @param {'live'|'fixture'} [opts.mode]
 * @param {string|null} [opts.datum] 'YYYY-MM-DD': the archived bulletin of that day instead of the latest
 *   (live mode; stations and weather stay live)
 * @param {string|null} [opts.fixture] snapshot name, required in fixture mode
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {{cached: Function}} [opts.cache] from createCache(); live mode only, a snapshot is never cached
 * @param {string} [opts.base] URL of the folder that holds `fixtures/` (default: `data/` next to the page)
 * @returns {{bulletin: Function, stations: Function, weather: Function}}
 *
 * Every method takes `{ force }` (skip the fresh cache entry) and resolves even if the request fails:
 * `{ value, fetchedAt, stale, error, url, missing }` with
 *   value      raw payload, or null if there is none
 *   fetchedAt  ISO time the payload was fetched from its origin (fixture mode: when the snapshot was
 *              taken, from its meta.json), or null
 *   stale      true if a refresh failed and `value` is the last good payload
 *   error      message of the failed request, else null (value null + error = nothing to show)
 *   missing    true if the origin has no such document (bulletin out of season, absent snapshot file)
 * `bulletin()` adds `archive` (dated or snapshot bulletin: never "current"). `weather(points)` resolves to a
 * list with one raw location per point, in point order (null where a chunk failed), ready for
 * `normalizeWeather(value, points)`, and adds `urls` (one request per 50 points).
 */
export function createSource({
  mode = 'live',
  datum = null,
  fixture = null,
  fetchImpl = (url, init) => fetch(url, init),
  cache,
  base,
} = {}) {
  if (mode === 'live') {
    if (datum !== null && !/^\d{4}-\d{2}-\d{2}$/.test(datum)) {
      throw new TypeError(`createSource: datum "${datum}" is not YYYY-MM-DD`);
    }
    return liveSource({ datum, fetchImpl, cache: cache ?? createCache() });
  }
  if (mode === 'fixture') {
    if (typeof fixture !== 'string' || !/^[\w.-]+$/.test(fixture) || fixture.startsWith('.')) {
      throw new TypeError(`createSource: fixture mode needs a snapshot name, got "${fixture}"`);
    }
    const root = base ?? defaultBase();
    return fixtureSource({ dir: `${root}${root.endsWith('/') ? '' : '/'}fixtures/${fixture}/`, fetchImpl });
  }
  throw new TypeError(`createSource: unknown mode "${mode}"`);
}

/** Folder that holds `static/` and `fixtures/`: `data/` next to the page. */
function defaultBase() {
  if (typeof document === 'undefined') throw new TypeError('createSource: base is required outside the browser');
  return new URL('data/', document.baseURI).href;
}

// --- live -----------------------------------------------------------------------------------------------------

function liveSource({ datum, fetchImpl, cache }) {
  /** GET with a time limit; `cache: 'no-cache'` makes the browser revalidate instead of reusing its copy. */
  const request = (url) => fetchImpl(url, { cache: 'no-cache', signal: AbortSignal.timeout(TIMEOUT_MS) });

  async function httpError(res, url) {
    let reason = '';
    try {
      reason = (await res.json())?.reason ?? ''; // Open-Meteo explains its 4xx answers
    } catch {
      // no JSON body
    }
    return new Error(`HTTP ${res.status} from ${new URL(url).host}${reason ? `: ${reason}` : ''}`);
  }

  async function getJson(url) {
    const res = await request(url);
    if (!res.ok) throw await httpError(res, url);
    return res.json();
  }

  /** Nothing loaded and nothing cached. */
  const failed = (error, url) => ({
    value: null, fetchedAt: null, stale: false, error: messageOf(error), url, missing: false,
  });

  return {
    async bulletin({ force = false } = {}) {
      const url = bulletinUrl(datum);
      const archive = datum !== null;
      const load = async () => {
        const res = await request(url);
        if (res.status === 404) return { missing: true, body: null }; // out of season, or no bulletin that day
        if (!res.ok) throw await httpError(res, url);
        return { missing: false, body: await res.json() };
      };
      const ttl = (answer) => (answer?.missing ? TTL.bulletinMissing : TTL.bulletin);
      try {
        const { value: answer, ...state } = await cache.cached(`bulletin:${datum ?? 'latest'}`, ttl, load, { force });
        return { value: answer.body, ...state, url, missing: answer.missing, archive };
      } catch (error) {
        return { ...failed(error, url), archive };
      }
    },

    async stations({ force = false } = {}) {
      try {
        const state = await cache.cached('stations', TTL.stations, () => getJson(STATIONS_URL), { force });
        return { ...state, url: STATIONS_URL, missing: false };
      } catch (error) {
        return failed(error, STATIONS_URL);
      }
    },

    async weather(points, { force = false } = {}) {
      const value = [];
      const urls = [];
      const errors = [];
      const times = [];
      let stale = false;
      // One request after the other, out of politeness towards a free service (200 points are four requests).
      for (let i = 0; i < points.length; i += WEATHER_CHUNK) {
        const part = points.slice(i, i + WEATHER_CHUNK);
        const url = weatherUrl(part);
        urls.push(url);
        let locations = [];
        try {
          const state = await cache.cached(`weather:${url}`, TTL.weather, () => getJson(url), { force });
          locations = Array.isArray(state.value) ? state.value : [state.value]; // one point: a single object
          times.push(state.fetchedAt);
          stale ||= state.stale;
          if (state.error) errors.push(state.error);
        } catch (error) {
          errors.push(messageOf(error));
        }
        for (let k = 0; k < part.length; k++) value.push(locations[k] ?? null);
      }
      const url = urls[0] ?? null;
      const error = errors[0] ?? null;
      if (urls.length > 0 && times.length === 0) return { ...failed(error, url), urls }; // no chunk at all
      // ISO strings of one format sort like their times: the oldest chunk dates the whole answer.
      return { value, fetchedAt: times.sort()[0] ?? null, stale, error, url, urls, missing: false };
    },
  };
}

// --- fixture --------------------------------------------------------------------------------------------------

/** Index of the location nearest to a point (an answer carries each location's grid-cell coordinates). */
function nearestIndex(locations, point) {
  const k = Math.cos((point.lat * Math.PI) / 180);
  let best = 0;
  let bestD = Infinity;
  locations.forEach((location, i) => {
    const d = (location.latitude - point.lat) ** 2 + ((location.longitude - point.lon) * k) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

function fixtureSource({ dir, fetchImpl }) {
  const files = new Map(); // file name -> promise of { value, error }

  /** Reads one snapshot file. A file that is not there (404, or the dev server's HTML fallback) is `null`. */
  async function readFile(name) {
    try {
      const res = await fetchImpl(dir + name, { cache: 'no-cache' });
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok || !type.includes('json')) return { value: null, error: null };
      return { value: await res.json(), error: null };
    } catch (error) {
      return { value: null, error: messageOf(error) };
    }
  }

  /** Each file is read once per source; `force` reads it again. */
  function file(name, force = false) {
    if (force || !files.has(name)) files.set(name, readFile(name));
    return files.get(name);
  }

  async function fromSnapshot(name, force) {
    const [{ value, error }, meta] = await Promise.all([file(name, force), file('meta.json')]);
    const fetchedAt = value === null ? null : (meta.value?.files?.[name]?.fetchedAt ?? null);
    return { value, fetchedAt, stale: false, error, url: dir + name, missing: value === null };
  }

  return {
    async bulletin({ force = false } = {}) {
      return { ...(await fromSnapshot('bulletin.json', force)), archive: true };
    },

    async stations({ force = false } = {}) {
      return fromSnapshot('stations.json', force);
    },

    /** The snapshot holds a few locations; every requested point gets the nearest one. */
    async weather(points, { force = false } = {}) {
      const state = await fromSnapshot('weather.json', force);
      const urls = [state.url];
      if (state.value === null) return { ...state, urls };
      const locations = (Array.isArray(state.value) ? state.value : [state.value]).filter(
        (location) => Number.isFinite(location?.latitude) && Number.isFinite(location?.longitude),
      );
      const value = points.map((point) => (locations.length ? locations[nearestIndex(locations, point)] : null));
      return { ...state, value, urls };
    },
  };
}
