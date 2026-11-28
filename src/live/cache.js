// Cache for live payloads: a fresh entry is served without a request, a failed refresh falls back to the
// last good entry. Storage is pluggable (IndexedDB in the browser, memory in Node). No DOM at import time.

const DB_NAME = 'skitouren-bayern';
const STORE = 'entries';

/** Entries in a Map: for Node, for tests and as the fallback when IndexedDB cannot be used. */
export function memoryStore() {
  const entries = new Map();
  return {
    get: async (key) => entries.get(key),
    set: async (key, entry) => void entries.set(key, entry),
    clear: async () => entries.clear(),
  };
}

/**
 * Entries in IndexedDB (localStorage is too small for the station feed and the weather payloads).
 * Every entry is also kept in memory, and that copy answers first. So a database that cannot be opened
 * (private windows), a full quota or a failing transaction cost the persistence, not the cache.
 * @param {string} [name] database name
 * @param {{factory?: IDBFactory}} [opts] `factory` replaces `globalThis.indexedDB` (tests)
 */
export function indexedDbStore(name = DB_NAME, { factory = globalThis.indexedDB } = {}) {
  const memory = memoryStore();
  let opening = null;

  /** Resolves to the open database, or to null if IndexedDB is unusable; never rejects. */
  const open = () =>
    (opening ??= new Promise((done) => {
      if (!factory) return done(null);
      try {
        const request = factory.open(name, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => db.close(); // another tab upgrades: step aside, memory carries on
          done(db);
        };
        request.onerror = () => done(null);
        request.onblocked = () => done(null);
      } catch {
        done(null);
      }
    }));

  /** One transaction with one request; resolves to the request's result, or to undefined on any failure. */
  async function run(mode, action) {
    const db = await open();
    if (!db) return undefined;
    try {
      return await new Promise((done, fail) => {
        const tx = db.transaction(STORE, mode);
        const request = action(tx.objectStore(STORE));
        tx.oncomplete = () => done(request.result);
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error);
      });
    } catch {
      return undefined;
    }
  }

  return {
    async get(key) {
      const held = await memory.get(key);
      if (held !== undefined) return held;
      const stored = await run('readonly', (store) => store.get(key));
      if (stored !== undefined) await memory.set(key, stored);
      return stored;
    },
    async set(key, entry) {
      await memory.set(key, entry);
      await run('readwrite', (store) => store.put(entry, key));
    },
    async clear() {
      await memory.clear();
      await run('readwrite', (store) => store.clear());
    },
  };
}

const defaultStore = () => (globalThis.indexedDB ? indexedDbStore() : memoryStore());

/**
 * @param {{get:(key:string)=>Promise<object|undefined>, set:(key:string, entry:object)=>Promise<void>,
 *   clear:()=>Promise<void>}} [store] defaults to IndexedDB where it exists, else memory
 * @param {{now?:()=>number}} [opts] clock in epoch milliseconds (tests)
 * @returns {{cached: Function, clear: () => Promise<void>}}
 */
export function createCache(store = defaultStore(), { now = Date.now } = {}) {
  const running = new Map(); // key -> promise of the loader run in flight

  async function read(key) {
    try {
      const entry = await store.get(key);
      const ok = entry && typeof entry === 'object' && 'value' in entry && Number.isFinite(Date.parse(entry.fetchedAt));
      return ok ? entry : null;
    } catch {
      return null; // a store that fails behaves like an empty one
    }
  }

  async function load(key, loader, old) {
    try {
      const entry = { value: await loader(), fetchedAt: new Date(now()).toISOString() };
      try {
        await store.set(key, entry);
      } catch {
        // not stored: the next call loads again
      }
      return { value: entry.value, fetchedAt: entry.fetchedAt, stale: false, error: null };
    } catch (error) {
      if (!old) throw error;
      return { value: old.value, fetchedAt: old.fetchedAt, stale: true, error: String(error?.message ?? error) };
    }
  }

  /**
   * The entry for `key` if it is younger than the TTL, otherwise the loader's result.
   * - Loader fails: the old entry with `stale: true` and the error message, or the error itself if there is none.
   * - Calls that arrive while a loader runs for the key wait for that run and share its result.
   * @param {string} key
   * @param {number|((value:any)=>number)} ttlMs milliseconds, or a function of the stored value
   * @param {() => Promise<any>} loader
   * @param {{force?: boolean}} [opts] force: run the loader even if the entry is fresh
   * @returns {Promise<{value:any, fetchedAt:string, stale:boolean, error:string|null}>} `fetchedAt` is an
   *   ISO 8601 UTC string
   */
  async function cached(key, ttlMs, loader, { force = false } = {}) {
    if (!running.has(key)) {
      const old = await read(key);
      if (old && !force) {
        const age = now() - Date.parse(old.fetchedAt);
        const ttl = typeof ttlMs === 'function' ? ttlMs(old.value) : ttlMs;
        if (age >= 0 && age < ttl) return { value: old.value, fetchedAt: old.fetchedAt, stale: false, error: null };
      }
      if (!running.has(key)) {
        const run = load(key, loader, old);
        running.set(key, run);
        const done = () => running.delete(key);
        run.then(done, done);
      }
    }
    return running.get(key);
  }

  async function clear() {
    try {
      await store.clear();
    } catch {
      // nothing to clear in a store that fails
    }
  }

  return { cached, clear };
}
