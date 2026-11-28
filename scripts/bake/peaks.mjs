// Bakes the peak labels: data/raw/osm/peaks.json -> public/data/static/peaks.json (`Peak[]`, see CONTRACT.md).
//
// Kept: named peaks with a readable elevation of at least 1,000 m. `prio` (0..100) orders the labels:
// mostly elevation, a little extra for peaks with a Wikidata or Wikipedia entry and for summit crosses,
// and every peak with a prominence of 300 m or more ranks above all the others.
//
// Usage: node scripts/bake/peaks.mjs
// The functions are exported for tests and for the export QA; the bake itself only runs when this
// file is the entry point.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { toModel } from '../../src/geo/mercator.js';

export const MIN_ELE_M = 1000;
/** Nothing in Bavaria is higher than the Zugspitze (2,962 m); larger values are tagging mistakes. */
export const MAX_ELE_M = 3000;
export const PROMINENT_M = 300;
/** Two nodes with the same name closer than this are one summit mapped twice. */
const SAME_PEAK_M = 150;

/**
 * Elevation tag -> metres, or null when the value cannot be read.
 * Accepts "1234", "1234 m", "1234.5", "1234,5", "1.234,5", "1,234.5", "1.234", "ca. 1234 m", "4049 ft".
 */
export function parseEle(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const text = raw.trim().toLowerCase().replace(/[\s  '’]/g, '');
  const match = /^(?:~|≈|ca\.?|circa)?(\d[\d.,]*)(m|meter|metres?|meters?|m?ü\.?(?:d\.?)?(?:nn|nhn|m|a)\.?|ft|feet)?$/.exec(text);
  if (!match) return null;
  let number = match[1].replace(/[.,]$/, '');
  const dot = number.lastIndexOf('.'), comma = number.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) {
    // Both separators: the later one is the decimal mark ("1.234,5" or "1,234.5").
    number = comma > dot ? number.replace(/\./g, '').replace(',', '.') : number.replace(/,/g, '');
  } else if (comma >= 0) {
    number = /^\d{1,3}(,\d{3})+$/.test(number) ? number.replace(/,/g, '') : number.replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(number)) {
    number = number.replace(/\./g, ''); // "1.234" groups thousands: no summit is surveyed to the millimetre
  }
  if (!/^\d+(\.\d+)?$/.test(number)) return null;
  const value = Number(number) * (match[2] === 'ft' || match[2] === 'feet' ? 0.3048 : 1);
  return Number.isFinite(value) ? value : null;
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/**
 * Label priority 0..100.
 * Without a prominence of 300 m: 0..70 (up to 60 for elevation between 1,000 and 3,000 m, +6 for a
 * Wikidata or Wikipedia entry, +4 for a summit cross). With it: 75..100 (elevation and prominence).
 */
export function peakPrio({ ele_m, prominence_m = null, wiki = false, cross = false }) {
  const height = clamp01((ele_m - MIN_ELE_M) / (MAX_ELE_M - MIN_ELE_M));
  let prio;
  if (prominence_m !== null && prominence_m >= PROMINENT_M) {
    prio = 75 + 15 * height + 10 * clamp01(Math.log(prominence_m / PROMINENT_M) / Math.log(2000 / PROMINENT_M));
  } else {
    prio = 60 * height + (wiki ? 6 : 0) + (cross ? 4 : 0);
  }
  return Math.round(prio * 10) / 10;
}

/**
 * Overpass `natural=peak` nodes -> `{ peaks: Peak[], counts }`, peaks sorted by falling priority.
 * `counts` names how many nodes each filter step left.
 */
export function bakePeaks(elements) {
  const counts = { nodes: 0, named: 0, withEleTag: 0, eleReadable: 0, elePlausible: 0, atLeastMinEle: 0, afterMerge: 0 };
  const skipped = { unreadable: [], implausible: [] };
  const peaks = [];
  for (const node of elements ?? []) {
    if (node.type !== 'node' || node.tags?.natural !== 'peak') continue;
    counts.nodes++;
    const tags = node.tags;
    const name = typeof tags.name === 'string' ? tags.name.trim().replace(/\s+/g, ' ') : '';
    if (!name) continue;
    counts.named++;
    if (tags.ele === undefined) continue;
    counts.withEleTag++;
    const ele = parseEle(tags.ele);
    if (ele === null) { skipped.unreadable.push(`${name}: ${tags.ele}`); continue; }
    counts.eleReadable++;
    if (ele <= 0 || ele > MAX_ELE_M) { skipped.implausible.push(`${name}: ${tags.ele}`); continue; }
    counts.elePlausible++;
    if (ele < MIN_ELE_M) continue;
    counts.atLeastMinEle++;
    const [x, z] = toModel(node.lon, node.lat);
    const prominence_m = parseEle(tags.prominence);
    peaks.push({
      id: `osm:n${node.id}`,
      name,
      ele_m: Math.round(ele),
      lon: Math.round(node.lon * 1e5) / 1e5,
      lat: Math.round(node.lat * 1e5) / 1e5,
      x: Math.round(x),
      z: Math.round(z),
      prio: peakPrio({ ele_m: ele, prominence_m, wiki: Boolean(tags.wikidata || tags.wikipedia), cross: tags['summit:cross'] === 'yes' }),
    });
  }
  peaks.sort((a, b) => b.prio - a.prio || b.ele_m - a.ele_m || (a.id < b.id ? -1 : 1));

  // A summit mapped twice under the same name keeps its better entry (the list is already in that order).
  const kept = [];
  const byName = new Map();
  for (const peak of peaks) {
    const same = byName.get(peak.name) ?? [];
    if (same.some((p) => Math.hypot(p.x - peak.x, p.z - peak.z) < SAME_PEAK_M)) continue;
    same.push(peak);
    byName.set(peak.name, same);
    kept.push(peak);
  }
  counts.afterMerge = kept.length;
  return { peaks: kept, counts, skipped };
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '../..');
  const source = resolve(root, 'data/raw/osm/peaks.json');
  const target = resolve(root, 'public/data/static/peaks.json');
  const raw = JSON.parse(await readFile(source, 'utf8'));
  const { peaks, counts, skipped } = bakePeaks(raw.elements);

  // One peak per line keeps the file small and its diffs readable.
  const text = `[\n${peaks.map((p) => JSON.stringify(p)).join(',\n')}\n]\n`;
  await mkdir(resolve(root, 'public/data/static'), { recursive: true });
  await writeFile(target, text);

  console.log(`peaks.json: ${peaks.length} peaks, ${(Buffer.byteLength(text) / 1024).toFixed(0)} KB, OSM data as of ${raw.osm3s?.timestamp_osm_base ?? 'unknown'}`);
  console.log(`  natural=peak nodes        ${counts.nodes}`);
  console.log(`  with a name               ${counts.named}`);
  console.log(`  with an ele tag           ${counts.withEleTag}`);
  console.log(`  ele readable              ${counts.eleReadable}  (skipped ${skipped.unreadable.length}${skipped.unreadable.length ? `: ${skipped.unreadable.join('; ')}` : ''})`);
  console.log(`  ele plausible (<= ${MAX_ELE_M} m) ${counts.elePlausible}  (skipped ${skipped.implausible.length}${skipped.implausible.length ? `: ${skipped.implausible.join('; ')}` : ''})`);
  console.log(`  ele >= ${MIN_ELE_M} m             ${counts.atLeastMinEle}`);
  console.log(`  after merging doubles     ${counts.afterMerge}`);
  const prominent = peaks.filter((p) => p.prio >= 75);
  console.log(`  prominence >= ${PROMINENT_M} m (prio 75..100): ${prominent.length}`);
  console.log(`  top: ${peaks.slice(0, 12).map((p) => `${p.name} ${p.ele_m} (${p.prio})`).join(', ')}`);
}
