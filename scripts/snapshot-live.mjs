// Saves the three live feeds as a snapshot for `createSource({ mode: 'fixture', fixture: <name> })`:
// a demo set while the avalanche season has not started, and a fixed state for QA.
//
//   node scripts/snapshot-live.mjs <name> [--bulletin-date YYYY-MM-DD]
//
// Writes public/data/fixtures/<name>/
//   bulletin.json  the archived bulletin of that date, or the latest one (left out if there is none)
//   stations.json  the station feed of today, trimmed to the model box widened by 0.1 degrees
//   weather.json   Open-Meteo of today for the points in points.json, one raw location per point
//   points.json    kept if it exists, else the ten region centres at 1600 m (edit it and run again)
//   meta.json      what was fetched, when and from where
// The feeds come through src/live/source.js, so a snapshot holds what the app gets in live mode.
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { WEATHER_MODEL } from '../src/domain/weather.js';
import { BBOX, toLonLat } from '../src/geo/mercator.js';
import { createCache, memoryStore } from '../src/live/cache.js';
import { createSource } from '../src/live/source.js';

const USAGE = 'usage: node scripts/snapshot-live.mjs <name> [--bulletin-date YYYY-MM-DD]';
const UA = { 'User-Agent': 'skitouren-bayern/0.1 (private use)' };
const REGION_POINT_ELE_M = 1600;
const BOX_MARGIN_DEG = 0.1;

function parseArgs(argv) {
  const args = { name: null, bulletinDate: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--bulletin-date') args.bulletinDate = argv[++i] ?? '';
    else if (args.name === null && !argv[i].startsWith('-')) args.name = argv[i];
    else throw new Error(`unexpected argument "${argv[i]}"\n${USAGE}`);
  }
  if (!args.name || !/^[\w.-]+$/.test(args.name) || args.name.startsWith('.')) {
    throw new Error(`missing or invalid name\n${USAGE}`);
  }
  if (args.bulletinDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(args.bulletinDate)) {
    throw new Error(`invalid --bulletin-date\n${USAGE}`);
  }
  return args;
}

const round4 = (v) => Number(v.toFixed(4));
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
/** A list as JSON with one element per line: small diffs, still plain JSON. */
const lines = (list) => `[\n${list.map((item) => JSON.stringify(item)).join(',\n')}\n]`;

const root = resolve(import.meta.dirname, '..');
const { name, bulletinDate } = parseArgs(process.argv.slice(2));
const dir = resolve(root, 'public/data/fixtures', name);
await mkdir(dir, { recursive: true });

const meta = {
  name,
  createdAt: new Date().toISOString(),
  command: `node scripts/snapshot-live.mjs ${process.argv.slice(2).join(' ')}`,
  note: '',
  files: {},
};
const today = meta.createdAt.slice(0, 10);

async function save(file, text) {
  await writeFile(resolve(dir, file), text.endsWith('\n') ? text : `${text}\n`);
  const bytes = Buffer.byteLength(text) + (text.endsWith('\n') ? 0 : 1);
  console.log(`${file}: ${bytes} bytes`);
  return bytes;
}

/** Fails loudly: a snapshot must not silently hold a stale or empty feed. */
function checked(label, result) {
  if (result.error) throw new Error(`${label}: ${result.error} (${result.url})`);
  return result;
}

// --- points ---------------------------------------------------------------------------------------------------

const { regions } = await readJson(resolve(root, 'public/data/static/regions.json'));
const regionPoints = regions.map((region) => {
  const [lon, lat] = toLonLat(...region.center);
  return { id: region.id, name: region.name, lat: round4(lat), lon: round4(lon), ele_m: REGION_POINT_ELE_M };
});
const pointsFile = resolve(dir, 'points.json');
const points = existsSync(pointsFile) ? await readJson(pointsFile) : regionPoints;
if (!existsSync(pointsFile)) await save('points.json', lines(points));
meta.files['points.json'] = {
  source:
    JSON.stringify(points) === JSON.stringify(regionPoints)
      ? `centres of the regions in public/data/static/regions.json at ${REGION_POINT_ELE_M} m, ids = region ids`
      : 'edited by hand, kept as found in the folder',
  points: points.length,
};

// --- feeds ----------------------------------------------------------------------------------------------------

const source = createSource({
  datum: bulletinDate,
  fetchImpl: (url, init = {}) => fetch(url, { ...init, headers: { ...init.headers, ...UA } }),
  cache: createCache(memoryStore()),
});

const bulletin = checked('bulletin', await source.bulletin());
const bulletinInfo = {
  url: bulletin.url, fetchedAt: bulletin.fetchedAt, archive: bulletin.archive, date: bulletinDate, missing: bulletin.missing,
};
if (bulletin.missing) {
  // HTTP 404: no bulletin (out of season). The snapshot then shows exactly that state.
  await rm(resolve(dir, 'bulletin.json'), { force: true });
  console.log('bulletin.json: none (HTTP 404), the snapshot has no bulletin');
} else {
  bulletinInfo.bulletins = bulletin.value?.bulletins?.length ?? 0;
  bulletinInfo.bytes = await save('bulletin.json', JSON.stringify(bulletin.value, null, 2));
}
meta.files['bulletin.json'] = bulletinInfo;

const stations = checked('stations', await source.stations());
const box = {
  west: round4(BBOX.west - BOX_MARGIN_DEG), east: round4(BBOX.east + BOX_MARGIN_DEG),
  south: round4(BBOX.south - BOX_MARGIN_DEG), north: round4(BBOX.north + BOX_MARGIN_DEG),
};
const { features = [], ...collection } = stations.value;
const kept = features.filter((feature) => {
  const [lon, lat] = feature?.geometry?.coordinates ?? [];
  return lon >= box.west && lon <= box.east && lat >= box.south && lat <= box.north;
});
// Members of the collection as delivered, features untouched, one per line.
const head = JSON.stringify(collection);
const stationsText = `${head.slice(0, -1)}${head === '{}' ? '' : ','}"features":${lines(kept)}}`;
JSON.parse(stationsText); // fail before writing if the assembly is not JSON
meta.files['stations.json'] = {
  url: stations.url, fetchedAt: stations.fetchedAt, featuresInFeed: features.length, features: kept.length, box,
  filter: `features inside BBOX (src/geo/mercator.js) widened by ${BOX_MARGIN_DEG} degrees, otherwise untouched`,
  bytes: await save('stations.json', stationsText),
};

const weather = checked('weather', await source.weather(points));
const axis = weather.value[0]?.hourly?.time ?? [];
const iso = (unix_s) => (Number.isFinite(unix_s) ? new Date(unix_s * 1000).toISOString() : null);
meta.files['weather.json'] = {
  urls: weather.urls, fetchedAt: weather.fetchedAt, model: WEATHER_MODEL, points: points.length,
  hours: axis.length, from: iso(axis[0]), to: iso(axis.at(-1)),
  bytes: await save('weather.json', lines(weather.value)),
};

// --- meta -----------------------------------------------------------------------------------------------------

const bulletinNote = bulletin.missing
  ? `No bulletin: ${bulletin.url} answered HTTP 404 on ${today}.`
  : bulletinDate
    ? `The bulletin is the archived one for ${bulletinDate}.`
    : `The bulletin is the latest one as of ${today}.`;
meta.note =
  `${bulletinNote} Stations and weather are the live feeds of ${today}, the day the snapshot was taken` +
  `${bulletinDate && bulletinDate !== today ? `, not of ${bulletinDate}` : ''}. ` +
  'For a consistent picture use the fetchedAt of weather.json as "now".';
await save('meta.json', JSON.stringify(meta, null, 2));
