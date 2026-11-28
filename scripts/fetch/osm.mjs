// OpenStreetMap export for the tour and peak layers (run rarely, results are committed):
//   data/raw/osm/relations.json  relations with piste:type=skitour and all their member ways (untouched Overpass JSON)
//   data/raw/osm/ways.json       every way with piste:type=skitour
//   data/raw/osm/peaks.json      every node with natural=peak
//   data/raw/osm/meta.json       queries, Overpass data timestamps, counts
//   data/raw/osm/stitch-qa.json  one entry per tour candidate, the basis for curating the tour set
//
// Usage: node scripts/fetch/osm.mjs [--force] [--no-qa]
//   Existing raw files are kept (the export is meant to run once); --force downloads them again.
//   Without a download the run only rebuilds meta.json and the QA table from the files on disk.
//   --no-qa stops after the export and meta.json.
//
// Data © OpenStreetMap contributors, ODbL.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { BBOX, toModel } from '../../src/geo/mercator.js';
import { distPointSegment, toMulti } from '../../src/geo/polygon.js';
import { buildRegions, regionAt } from '../../src/domain/regions.js';
import {
  stitchRelation, tourCandidates, lineLength, networkLength, lineIndex, overlapShare, GAP_MAX_M, DIFFICULTY_ORDER,
} from '../../src/domain/stitch.js';
import { parseEle } from '../bake/peaks.mjs';

const root = resolve(import.meta.dirname, '../..');
const out = resolve(root, 'data/raw/osm');
const args = new Set(process.argv.slice(2));
const FORCE = args.has('--force');

const UA = 'skitouren-bayern/0.1 (private use)';
/** Public Overpass instances: the main server first, the fallback after it kept failing. */
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const MAX_TRIES = 6; // per query, over both instances
const TRIES_ON_PRIMARY = 3;
const PAUSES_S = [10, 20, 40, 80, 160]; // before try 2..6
const REQUEST_TIMEOUT_MS = 300_000;

const BOX = `${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east}`;
const HEAD = '[out:json][timeout:180];area["ISO3166-2"="DE-BY"]->.by;';
/** Every query is limited to the Bavarian state area and to the model box. */
const QUERIES = {
  // Member ways are fetched whole and regardless of the area, so parts across the border stay attached.
  'relations.json': `${HEAD}relation["piste:type"="skitour"](area.by)(${BOX});out body;way(r);out body geom;`,
  'ways.json': `${HEAD}way["piste:type"="skitour"](area.by)(${BOX});out body geom;`,
  'peaks.json': `${HEAD}node["natural"="peak"](area.by)(${BOX});out body;`,
};

/** Figures of the first survey of the same area; the export is checked against them. */
const SURVEY = { relations: 85, relationsNamed: 84, relationsWithDifficulty: 45, ways: 266, waysNamed: 47, peaksNamedWithEle: 2000 };

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** One POST to one instance. Resolves to the untouched response text and its parsed JSON, or throws with a short reason. */
async function requestOverpass(endpoint, query) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `data=${encodeURIComponent(query)}`,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`no JSON (${text.slice(0, 80).replace(/\s+/g, ' ')})`);
  }
  // Overpass answers 200 with a "remark" when a query ran out of time or memory: the result is partial.
  if (json.remark) throw new Error(`remark: ${json.remark}`);
  if (!Array.isArray(json.elements)) throw new Error('no elements array');
  return { text, json };
}

/** Up to six tries with growing pauses, one request at a time; the second instance takes over after three failures. */
async function overpass(name, query) {
  const errors = [];
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    const endpoint = ENDPOINTS[attempt <= TRIES_ON_PRIMARY ? 0 : 1];
    const started = Date.now();
    try {
      const result = await requestOverpass(endpoint, query);
      console.log(`${name}: try ${attempt} on ${new URL(endpoint).host} ok, ${result.text.length} bytes in ${((Date.now() - started) / 1000).toFixed(1)} s`);
      return { ...result, endpoint, tries: attempt };
    } catch (error) {
      const reason = error.name === 'TimeoutError' ? 'request timed out' : error.message;
      errors.push(`${new URL(endpoint).host}: ${reason}`);
      console.log(`${name}: try ${attempt} on ${new URL(endpoint).host} failed (${reason})`);
      if (attempt < MAX_TRIES) {
        const pause = PAUSES_S[attempt - 1];
        console.log(`${name}: waiting ${pause} s`);
        await sleep(pause * 1000);
      }
    }
  }
  throw new Error(`${name}: all ${MAX_TRIES} tries failed\n  ${errors.join('\n  ')}`);
}

const countBy = (list, key) => {
  const counts = {};
  for (const item of list) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
};

/** Counts that are compared with the figures of the first survey (85 relations, 266 ways, about 2,000 named peaks). */
function summarize(raw) {
  const relations = raw['relations.json'].elements.filter((e) => e.type === 'relation');
  const memberWays = raw['relations.json'].elements.filter((e) => e.type === 'way');
  const ways = raw['ways.json'].elements.filter((e) => e.type === 'way');
  const peaks = raw['peaks.json'].elements.filter((e) => e.type === 'node');
  const memberIds = new Set();
  const memberTypes = { node: 0, way: 0, relation: 0 };
  for (const relation of relations) {
    for (const member of relation.members ?? []) {
      memberTypes[member.type] = (memberTypes[member.type] ?? 0) + 1;
      if (member.type === 'way') memberIds.add(member.ref);
    }
  }
  const fetched = new Set(memberWays.map((w) => w.id));
  const standalone = ways.filter((w) => !memberIds.has(w.id));
  const named = (e) => Boolean(e.tags?.name?.trim());
  return {
    relations: {
      total: relations.length,
      named: relations.filter(named).length,
      withDifficulty: relations.filter((r) => r.tags?.['piste:difficulty']).length,
      difficulty: countBy(relations.filter((r) => r.tags?.['piste:difficulty']), (r) => r.tags['piste:difficulty']),
      memberRefs: memberTypes,
      memberWays: memberIds.size,
      memberWaysFetched: fetched.size,
      memberWaysMissing: [...memberIds].filter((id) => !fetched.has(id)).length,
      memberWaysTaggedSkitour: memberWays.filter((w) => w.tags?.['piste:type'] === 'skitour').length,
    },
    ways: {
      total: ways.length,
      named: ways.filter(named).length,
      inRelation: ways.length - standalone.length,
      standalone: standalone.length,
      standaloneNamed: standalone.filter(named).length,
      standaloneNames: new Set(standalone.filter(named).map((w) => w.tags.name.trim())).size,
    },
    peaks: {
      total: peaks.length,
      named: peaks.filter(named).length,
      namedWithEle: peaks.filter((p) => named(p) && p.tags.ele !== undefined).length,
    },
  };
}

await mkdir(out, { recursive: true });
const metaPath = resolve(out, 'meta.json');
const previous = existsSync(metaPath) ? JSON.parse(await readFile(metaPath, 'utf8')) : { files: {} };
const meta = {
  source: 'OpenStreetMap via the Overpass API',
  attribution: '© OpenStreetMap contributors, ODbL 1.0',
  area: 'ISO3166-2=DE-BY',
  bbox: BBOX,
  files: {},
};
const raw = {};

for (const [name, query] of Object.entries(QUERIES)) {
  const path = resolve(out, name);
  let info = previous.files?.[name];
  if (FORCE || !existsSync(path)) {
    const result = await overpass(name, query);
    await writeFile(path, result.text); // untouched answer
    raw[name] = result.json;
    info = { endpoint: result.endpoint, fetchedAt: new Date().toISOString(), tries: result.tries };
  } else {
    raw[name] = JSON.parse(await readFile(path, 'utf8'));
    console.log(`${name}: kept (use --force to download again)`);
  }
  const text = await readFile(path, 'utf8');
  meta.files[name] = {
    query,
    endpoint: info?.endpoint ?? null,
    fetchedAt: info?.fetchedAt ?? null,
    tries: info?.tries ?? null,
    timestamp_osm_base: raw[name].osm3s?.timestamp_osm_base ?? null,
    timestamp_areas_base: raw[name].osm3s?.timestamp_areas_base ?? null,
    generator: raw[name].generator ?? null,
    bytes: Buffer.byteLength(text),
    elements: countBy(raw[name].elements, (e) => e.type),
  };
}

// The export is as old as its oldest answer.
meta.timestamp_osm_base = Object.values(meta.files).map((f) => f.timestamp_osm_base).sort()[0] ?? null;
meta.counts = summarize(raw);
const found = {
  relations: meta.counts.relations.total, relationsNamed: meta.counts.relations.named,
  relationsWithDifficulty: meta.counts.relations.withDifficulty,
  ways: meta.counts.ways.total, waysNamed: meta.counts.ways.named, peaksNamedWithEle: meta.counts.peaks.namedWithEle,
};
meta.survey = Object.fromEntries(Object.keys(SURVEY).map((key) => [key, { survey: SURVEY[key], export: found[key] }]));
await writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n');
console.log(`meta.json: data as of ${meta.timestamp_osm_base}`);
console.log(JSON.stringify(meta.counts, null, 2));
for (const [key, { survey, export: now }] of Object.entries(meta.survey)) {
  console.log(`  ${key.padEnd(24)} export ${String(now).padStart(5)}   survey ${String(survey).padStart(5)}${key === 'peaksNamedWithEle' ? ' (about)' : ''}${now === survey ? '' : `   difference ${now - survey > 0 ? '+' : ''}${now - survey}`}`);
}

// -------------------------------------------------------------------------------------------------
// QA: every relation and every group of loose ways is stitched once and described in stitch-qa.json
// -------------------------------------------------------------------------------------------------

/** Two candidates are duplicates when each runs along the other's line for at least this share. */
const DUPLICATE_SHARE = 0.6;
/** A candidate is part of a longer one when this share of it lies on the other's line or variants. */
const PART_SHARE = 0.9;
/** Pairs below this share are not listed under `overlaps`. */
const LISTED_SHARE = 0.4;
const OVERLAP_TOLERANCE_M = 30;
const SHORT_M = 1000;
/** A named peak this close to the line is offered as a hint for the destination. */
const PEAK_NEAR_M = 250;

/** Relation tags that matter for curating; copied to the entry when present. */
const KEPT_TAGS = [
  'piste:difficulty', 'piste:grooming', 'description', 'from', 'to', 'via', 'alt_name', 'ref', 'symbol',
  'opening_hours', 'access', 'access:conditional', 'piste:oneway', 'oneway', 'lit', 'piste:lit', 'operator',
  'website', 'wikidata', 'wikipedia', 'fixme', 'note',
];
const PISTE_NAME = /pistentour|pistenskitour|skitourenabend|aufstiegsroute|aufstiegsspur|tourengeher|tourenanstieg|abendtour|feierabend/i;
const PISTE_TEXT = /pistentour|pistenskitour|skitourenabend|vom skigebiet/i;
const GROOMED = /classic|skating|mogul|scooter/i;

const r5 = (v) => Math.round(v * 1e5) / 1e5;
const round = (v) => Math.round(v);
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

/** Midpoints of pieces of at most `step_m` along a line, each with the length it stands for. */
function samplePoints(line, step_m = 50) {
  const points = [];
  for (let i = 1; i < line.length; i++) {
    const [lonA, latA] = line[i - 1], [lonB, latB] = line[i];
    const length = lineLength([line[i - 1], line[i]]);
    const pieces = Math.max(1, Math.ceil(length / step_m));
    for (let k = 0; k < pieces; k++) {
      const t = (k + 0.5) / pieces;
      points.push({ lon: lonA + (lonB - lonA) * t, lat: latA + (latB - latA) * t, weight: length / pieces });
    }
  }
  return points;
}

/** (lon, lat) -> inside Bavaria, from the state boundary of the regions stream; null when that file is missing. */
async function loadBavaria() {
  const path = resolve(root, 'data/raw/regions/bayern.geojson');
  if (!existsSync(path)) return null;
  const multi = toMulti((await readJson(path)).features[0].geometry);
  // Even-odd ray casting only ever counts edges that straddle the latitude of the point, so the
  // 100,000 edges of the boundary shrink to the ones that reach into the model box.
  const edges = [];
  for (const polygon of multi) {
    for (const ring of polygon) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [lonA, latA] = ring[i], [lonB, latB] = ring[j];
        if (Math.max(latA, latB) >= BBOX.south - 0.3 && Math.min(latA, latB) <= BBOX.north + 0.3) edges.push([lonA, latA, lonB, latB]);
      }
    }
  }
  return (lon, lat) => {
    let inside = false;
    for (const [lonA, latA, lonB, latB] of edges) {
      if (latA > lat !== latB > lat && lon < ((lonB - lonA) * (lat - latA)) / (latB - latA) + lonA) inside = !inside;
    }
    return inside;
  };
}

/** Avalanche regions in model coordinates; empty when the regions stream has not fetched them yet. */
async function loadRegions() {
  const geo = resolve(root, 'data/raw/regions/DE-BY_micro-regions.geojson');
  const names = resolve(root, 'data/raw/regions/names.de.json');
  if (!existsSync(geo) || !existsSync(names)) return [];
  return buildRegions(await readJson(geo), await readJson(names));
}

/** Named peaks with a readable elevation, in model coordinates. */
function namedPeaks(peaksExport) {
  const peaks = [];
  for (const node of peaksExport.elements) {
    const name = node.tags?.name?.trim();
    const ele = parseEle(node.tags?.ele);
    if (node.type !== 'node' || !name || ele === null) continue;
    const [x, z] = toModel(node.lon, node.lat);
    peaks.push({ name, ele_m: Math.round(ele), x, z });
  }
  return peaks;
}

/** Hint for the destination of a tour: the highest named peak within PEAK_NEAR_M of the line. */
function nearPeak(lineModel, box, peaks) {
  let best = null;
  for (const peak of peaks) {
    if (peak.x < box.x0 - PEAK_NEAR_M || peak.x > box.x1 + PEAK_NEAR_M || peak.z < box.z0 - PEAK_NEAR_M || peak.z > box.z1 + PEAK_NEAR_M) continue;
    if (best && peak.ele_m <= best.ele_m) continue;
    let d = Infinity;
    for (let i = 1; i < lineModel.length; i++) d = Math.min(d, distPointSegment([peak.x, peak.z], lineModel[i - 1], lineModel[i]));
    if (d <= PEAK_NEAR_M) best = { name: peak.name, ele_m: peak.ele_m, dist_m: round(d) };
  }
  return best;
}

/** Why a candidate looks like a tour on or beside groomed pistes (evening tours, ascent lanes of ski areas). */
function pisteHints(candidate, downhillShare) {
  const tags = candidate.tags;
  const hints = [];
  if (PISTE_NAME.test(candidate.name ?? '')) hints.push('name');
  if (PISTE_TEXT.test(tags.description ?? '')) hints.push('description');
  if (/aufstiegsroute/i.test(tags.symbol ?? '')) hints.push('signs');
  if (GROOMED.test(tags['piste:grooming'] ?? '')) hints.push('groomed');
  if (tags.lit === 'yes' || tags['piste:lit'] === 'yes') hints.push('lit');
  if (tags.opening_hours || tags['access:conditional']) hints.push('opening hours');
  if (downhillShare >= 0.5) hints.push('on downhill pistes');
  return hints;
}

/**
 * Stitches one candidate (without elevations) and collects what a curator needs to judge it.
 * @returns {{entry:object, line:number[][], variants:number[][][], box:object}} `entry` goes to stitch-qa.json
 */
function describe(candidate, context) {
  const { regions, inBavaria, peaks } = context;
  const stitched = stitchRelation(candidate.ways);
  const { line, variants, gaps } = stitched;
  const variants_m = variants.reduce((sum, v) => sum + lineLength(v), 0);
  const bridges_m = gaps.reduce((sum, g) => sum + g.length_m, 0);

  // What the dropped pieces add up to, and how far a bridge would have to reach to attach them.
  let fragments_m = 0, fragmentGaps_m = [];
  if (stitched.fragments > 0) {
    fragments_m = Math.max(0, networkLength(candidate.ways) - (stitched.length_m + variants_m - bridges_m));
    const wide = stitchRelation(candidate.ways, { maxGap_m: 5000 });
    fragmentGaps_m = wide.gaps.filter((g) => g.length_m >= GAP_MAX_M).map((g) => round(g.length_m)).sort((a, b) => a - b);
  }

  const points = [line, ...variants].flat();
  const lons = points.map((p) => p[0]), lats = points.map((p) => p[1]);
  const bbox = points.length
    ? { west: r5(Math.min(...lons)), south: r5(Math.min(...lats)), east: r5(Math.max(...lons)), north: r5(Math.max(...lats)) }
    : null;

  // Shares of the main line by avalanche region and inside Bavaria.
  const samples = samplePoints(line);
  const total = samples.reduce((sum, p) => sum + p.weight, 0) || 1;
  const shares = {};
  let bavaria = 0;
  for (const p of samples) {
    const [x, z] = toModel(p.lon, p.lat);
    const region = regionAt(regions, x, z);
    if (region) shares[region.id] = (shares[region.id] ?? 0) + p.weight / total;
    if (inBavaria?.(p.lon, p.lat)) bavaria += p.weight / total;
  }
  const ranked = Object.entries(shares).sort((a, b) => b[1] - a[1]);
  const region = ranked.length ? ranked[0][0] : null;
  const inRegions = ranked.reduce((sum, [, share]) => sum + share, 0);

  const lineModel = line.map(([lon, lat]) => toModel(lon, lat));
  const xs = lineModel.map((p) => p[0]), zs = lineModel.map((p) => p[1]);
  const box = { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };

  // Share of the member ways that are downhill pistes themselves.
  let memberLength = 0, downhill = 0;
  for (const element of candidate.elements) {
    const length = lineLength(element.geometry.filter(Boolean).map((p) => [p.lon, p.lat]));
    memberLength += length;
    if (/downhill/.test(element.tags?.['piste:type'] ?? '')) downhill += length;
  }
  const downhillShare = memberLength ? downhill / memberLength : 0;
  // For relations without a grade of their own: the grades on their ways that are tagged as ski tour, easiest first.
  const wayGrades = new Set(candidate.elements
    .filter((e) => e.tags?.['piste:type'] === 'skitour' && e.tags['piste:difficulty'])
    .map((e) => e.tags['piste:difficulty']));

  const tags = {};
  for (const key of KEPT_TAGS) if (candidate.tags[key] !== undefined) tags[key] = candidate.tags[key];
  const [kind, osmId] = [candidate.id[4] === 'r' ? 'relation' : 'way', candidate.id.slice(5)];
  const hints = pisteHints(candidate, downhillShare);

  const flags = [];
  if (!candidate.name) flags.push('unnamed');
  if (stitched.fragments > 0) flags.push('multi-fragment');
  if (gaps.some((g) => g.onLine)) flags.push('bridged-gap');
  if (stitched.length_m < SHORT_M) flags.push('short');
  if (line.length > 2 && line[0][0] === line.at(-1)[0] && line[0][1] === line.at(-1)[1]) flags.push('loop');
  if (variants_m >= 0.5 * stitched.length_m && variants_m > 0) flags.push('variants-long');
  if (hints.length) flags.push('piste-tour');
  if (/abfahrt/i.test(candidate.name ?? '') || /^\s*(ski(touren)?)?abfahrt/i.test(candidate.tags.description ?? '')) flags.push('descent');
  if (candidate.tags.fixme) flags.push('fixme');
  if (candidate.missingWays) flags.push('missing-ways');
  if (inBavaria && bavaria < 0.5) flags.push('mostly-abroad');
  if (regions.length && inRegions < 0.5) flags.push('outside-regions');
  for (const parent of candidate.childOf) flags.push(`child-of:${parent}`);

  return {
    entry: {
      id: candidate.id,
      kind: candidate.kind,
      osm_url: `https://www.openstreetmap.org/${kind}/${osmId}`,
      name: candidate.name,
      tags,
      wayDifficulties: [...wayGrades].sort((a, b) => DIFFICULTY_ORDER.indexOf(a) - DIFFICULTY_ORDER.indexOf(b)),
      ways: candidate.ways.length,
      wayIds: candidate.kind === 'ways' ? candidate.ways.map((w) => w.id) : undefined,
      length_m: round(stitched.length_m),
      fragments: stitched.fragments,
      fragments_m: round(fragments_m),
      fragmentGaps_m,
      gaps: gaps.map((g) => ({ length_m: Math.round(g.length_m * 10) / 10, onLine: g.onLine, from: g.from.map(r5), to: g.to.map(r5) })),
      variants: variants.length,
      variants_m: round(variants_m),
      bbox,
      start: line.length ? line[0].map(r5) : null,
      end: line.length ? line.at(-1).map(r5) : null,
      region,
      regionShares: Object.fromEntries(ranked.map(([id, share]) => [id, Math.round(share * 100) / 100])),
      inBavaria: inBavaria ? Math.round(bavaria * 100) / 100 : null,
      nearPeak: nearPeak(lineModel, box, peaks),
      downhillShare: Math.round(downhillShare * 100) / 100,
      pisteHints: hints,
      overlaps: [],
      flags,
    },
    line,
    variants,
    box,
  };
}

/** Fills `overlaps` and the flags `duplicate-of:` and `part-of:`. */
function compareAll(items) {
  for (const item of items) {
    item.lineIndex = lineIndex([item.line]);
    item.allIndex = lineIndex([item.line, ...item.variants]);
  }
  const reach = OVERLAP_TOLERANCE_M * 1.1;
  const apart = (a, b) => a.x0 > b.x1 + reach || b.x0 > a.x1 + reach || a.z0 > b.z1 + reach || b.z0 > a.z1 + reach;
  const pairs = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (a.line.length < 2 || b.line.length < 2 || apart(a.box, b.box)) continue;
      const pair = {
        a, b,
        ab: overlapShare(a.line, b.lineIndex, OVERLAP_TOLERANCE_M), ba: overlapShare(b.line, a.lineIndex, OVERLAP_TOLERANCE_M),
        abAll: overlapShare(a.line, b.allIndex, OVERLAP_TOLERANCE_M), baAll: overlapShare(b.line, a.allIndex, OVERLAP_TOLERANCE_M),
      };
      if (Math.max(pair.abAll, pair.baAll) >= LISTED_SHARE) pairs.push(pair);
    }
  }
  const pct = (v) => Math.round(v * 100) / 100;
  // An entry lists the others it runs along, and the others that run along it unless they are mere stubs.
  const listed = (own, other, otherItem) => own >= LISTED_SHARE || (other >= LISTED_SHARE && otherItem.entry.length_m >= SHORT_M);
  for (const { a, b, ab, ba, abAll, baAll } of pairs) {
    if (listed(abAll, baAll, b)) a.entry.overlaps.push({ id: b.entry.id, share: pct(ab), shareWithVariants: pct(abAll), shareOfOther: pct(ba) });
    if (listed(baAll, abAll, a)) b.entry.overlaps.push({ id: a.entry.id, share: pct(ba), shareWithVariants: pct(baAll), shareOfOther: pct(ab) });
  }
  for (const item of items) item.entry.overlaps.sort((p, q) => q.share - p.share || q.shareWithVariants - p.shareWithVariants);

  // Of two duplicates the weaker one carries the flag: loose ways before relations, descents before
  // ascents, children before parents, then the shorter line, then the younger OSM object.
  const strength = (item) => [
    item.entry.kind === 'relation' ? 1 : 0,
    item.entry.flags.includes('descent') ? 0 : 1,
    item.entry.flags.some((f) => f.startsWith('child-of:')) ? 0 : 1,
    item.entry.name ? 1 : 0,
    item.entry.length_m,
    -Number(item.entry.id.slice(5)),
  ];
  const stronger = (p, q) => {
    const sp = strength(p), sq = strength(q);
    for (let k = 0; k < sp.length; k++) if (sp[k] !== sq[k]) return sp[k] > sq[k];
    return false;
  };
  const duplicateOf = new Map(), partOf = new Map();
  for (const { a, b, ab, ba, abAll, baAll } of pairs) {
    if (ab >= DUPLICATE_SHARE && ba >= DUPLICATE_SHARE) {
      const [weak, strong] = stronger(a, b) ? [b, a] : [a, b];
      const known = duplicateOf.get(weak);
      if (!known || stronger(strong, known)) duplicateOf.set(weak, strong);
      continue;
    }
    for (const [part, whole, share] of [[a, b, abAll], [b, a, baAll]]) {
      if (share < PART_SHARE || whole.entry.length_m <= part.entry.length_m) continue;
      const known = partOf.get(part);
      if (!known || whole.entry.length_m < known.entry.length_m) partOf.set(part, whole); // the tightest fit
    }
  }
  for (const [weak, strong] of duplicateOf) weak.entry.flags.push(`duplicate-of:${strong.entry.id}`);
  for (const [part, whole] of partOf) part.entry.flags.push(`part-of:${whole.entry.id}`);
}

const cut = (text, width) => (text.length > width ? `${text.slice(0, width - 1)}…` : text).padEnd(width);
const GRADE = { novice: 'nov', easy: 'easy', intermediate: 'mid', advanced: 'adv', expert: 'exp', freeride: 'free', extreme: 'extr' };

/** One line per candidate under the heading of its avalanche region; a grade in brackets comes from the ways. */
function printTable(entries, regions) {
  const km = (m) => (m / 1000).toFixed(1);
  const header = `  ${'id'.padEnd(15)} ${'name'.padEnd(40)} ${'grade'.padEnd(6)} ${'ways'.padStart(4)} ${'km'.padStart(5)} ${'variants'.padStart(9)} ${'frag'.padStart(4)} ${'gaps'.padStart(4)} ${'BY%'.padStart(4)}  ${'peak near the line'.padEnd(24)} flags`;
  const row = (e) => {
    const grade = GRADE[e.tags['piste:difficulty']] ?? (e.wayDifficulties.length ? `(${GRADE[e.wayDifficulties.at(-1)] ?? '?'})` : '');
    const variants = e.variants ? `${e.variants}/${km(e.variants_m)}` : '';
    const peak = e.nearPeak ? `${e.nearPeak.name} ${e.nearPeak.ele_m}` : '';
    return `  ${e.id.padEnd(15)} ${cut(e.name ?? '(no name)', 40)} ${grade.padEnd(6)} ${String(e.ways).padStart(4)} ${km(e.length_m).padStart(5)} ${variants.padStart(9)} ${String(e.fragments || '').padStart(4)} ${String(e.gaps.length || '').padStart(4)} ${(e.inBavaria === null ? '' : String(round(e.inBavaria * 100))).padStart(4)}  ${cut(peak, 24)} ${e.flags.join(', ')}`;
  };
  const sections = [...regions.map((r) => ({ title: `${r.id} ${r.name}`, list: entries.filter((e) => e.region === r.id) })),
    { title: 'outside the avalanche regions', list: entries.filter((e) => !e.region) }];
  console.log(`\nTour candidates by avalanche region, west to east (${entries.length})\n${header}`);
  for (const { title, list } of sections) {
    if (!list.length) continue;
    console.log(`\n${title} (${list.length})`);
    for (const e of list) console.log(row(e)); // already in west-to-east order
  }
}

/** Counts for the head of stitch-qa.json and for the console. */
function qaSummary(entries, regions) {
  const count = (list, test) => list.filter(test).length;
  const flagCounts = {};
  for (const e of entries) for (const flag of e.flags) flagCounts[flag.split(':')[0]] = (flagCounts[flag.split(':')[0]] ?? 0) + 1;
  const oneLine = (e) => e.fragments === 0 && !e.gaps.some((g) => g.onLine);
  const byRegion = {};
  for (const r of [...regions.map((x) => x.id), 'none']) {
    const list = entries.filter((e) => (e.region ?? 'none') === r);
    byRegion[r] = { candidates: list.length, relations: count(list, (e) => e.kind === 'relation'), unflagged: count(list, (e) => e.flags.length === 0) };
  }
  return {
    candidates: entries.length,
    relations: count(entries, (e) => e.kind === 'relation'),
    namedWayGroups: count(entries, (e) => e.kind === 'ways' && e.name),
    unnamedWayGroups: count(entries, (e) => e.kind === 'ways' && !e.name),
    oneLineNoVariants: count(entries, (e) => oneLine(e) && e.variants === 0),
    oneLineWithVariants: count(entries, (e) => oneLine(e) && e.variants > 0),
    bridgedGapOnLine: count(entries, (e) => e.fragments === 0 && e.gaps.some((g) => g.onLine)),
    multiFragment: count(entries, (e) => e.fragments > 0),
    unflagged: count(entries, (e) => e.flags.length === 0),
    flags: Object.fromEntries(Object.entries(flagCounts).sort((a, b) => b[1] - a[1])),
    byRegion,
  };
}

if (!args.has('--no-qa')) {
  const regions = await loadRegions();
  const context = { regions, inBavaria: await loadBavaria(), peaks: namedPeaks(raw['peaks.json']) };
  if (!regions.length) console.log('QA: no avalanche regions under data/raw/regions, candidates are listed without a region');
  const items = tourCandidates(raw['relations.json'], raw['ways.json']).map((candidate) => describe(candidate, context));
  compareAll(items);
  const entries = items.map((item) => item.entry);
  // Entries in the order of the table: by region from west to east, then by longitude.
  const order = (e) => (e.region ? regions.findIndex((r) => r.id === e.region) : regions.length);
  const midLon = (e) => (e.bbox ? (e.bbox.west + e.bbox.east) / 2 : 0);
  entries.sort((a, b) => order(a) - order(b) || midLon(a) - midLon(b));
  const qa = {
    source: 'data/raw/osm/relations.json, ways.json, peaks.json',
    timestamp_osm_base: meta.timestamp_osm_base,
    rules: {
      gapMax_m: GAP_MAX_M,
      short_m: SHORT_M,
      overlapTolerance_m: OVERLAP_TOLERANCE_M,
      duplicateShare: DUPLICATE_SHARE,
      partShare: PART_SHARE,
      peakNear_m: PEAK_NEAR_M,
      line: 'no elevation yet: the line is the longest shortest path between two loose ends and starts at its northern end',
    },
    summary: qaSummary(entries, regions),
    candidates: entries,
  };
  // Head pretty-printed, one candidate per line: small, and a changed candidate is a one-line diff.
  const head = JSON.stringify({ ...qa, candidates: [] }, null, 1).replace(/"candidates": \[\]\n\}$/, '"candidates": [');
  await writeFile(resolve(out, 'stitch-qa.json'), `${head}\n${entries.map((e) => `  ${JSON.stringify(e)}`).join(',\n')}\n ]\n}\n`);
  printTable(entries, regions);
  console.log(`\nstitch-qa.json: ${entries.length} candidates`);
  console.log(JSON.stringify(qa.summary, null, 2));
}
