// Downloads the raw region sources into data/raw/regions/ (run rarely, results are committed):
//   - EAWS micro-regions for Bavaria (CC0) and their German names
//   - the Bavarian state boundary from OpenStreetMap via Nominatim (ODbL), used for the "inside Bavaria" mask
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const out = resolve(root, 'data/raw/regions');
const UA = { 'User-Agent': 'skitouren-bayern/0.1 (private use)' };

const sources = [
  ['DE-BY_micro-regions.geojson', 'https://regions.avalanches.org/micro-regions/DE-BY_micro-regions.geojson.json'],
  ['names.de.json', 'https://regions.avalanches.org/micro-regions_names/de.json'],
  // One request, well inside the Nominatim usage policy (max 1 request per second, identified client).
  ['bayern.geojson', 'https://nominatim.openstreetmap.org/search?state=Bayern&country=Deutschland&format=geojson&polygon_geojson=1&limit=1'],
];

await mkdir(out, { recursive: true });
const meta = { fetchedAt: new Date().toISOString(), files: {} };
for (const [name, url] of sources) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const text = await res.text();
  JSON.parse(text); // fail loudly on anything that is not JSON
  await writeFile(resolve(out, name), text);
  meta.files[name] = { url, bytes: text.length };
  console.log(`${name}: ${text.length} bytes`);
}
await writeFile(resolve(out, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
