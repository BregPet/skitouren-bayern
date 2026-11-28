// Bakes the curated tour set into public/data/static/tours.json.
// Inputs: data/raw/osm/{relations,ways,stitch-qa}.json (scripts/fetch/osm.mjs), data/tours.curated.json,
// public/data/static/peaks.json, the region sources, and zoom-13 terrain tiles (downloaded on demand).
// Every figure (length, ascent, slope, aspect, summit) is computed here from the terrain.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { toModel, toLonLat, groundScale } from '../../src/geo/mercator.js';
import { simplifyLine } from '../../src/geo/polygon.js';
import { buildRegions, REGION_IDS } from '../../src/domain/regions.js';
import { tourCandidates, stitchRelation } from '../../src/domain/stitch.js';
import { tourProfile, orientUphill, regionShares } from '../../src/domain/metrics.js';
import { cleanTourName, mapDifficulty, selectCandidate, isRoundTrip, flagNames, MIN_TOUR_ASCENT_M } from '../../src/domain/tours.js';
import { createHeightfield } from '../../src/terrain/heightfield.js';
import { loadGrid } from '../lib/tiles.mjs';

const root = resolve(import.meta.dirname, '../..');
const readJson = async (path) => JSON.parse(await readFile(resolve(root, path), 'utf8'));

const DETAIL_ZOOM = 13;
const MARGIN_DEG = 0.006; // about 450 m around a tour, enough for the 100 m corridor
const SUMMIT_SNAP_M = 250;
const LINE_TOLERANCE_M = 3;

const relations = await readJson('data/raw/osm/relations.json');
const ways = await readJson('data/raw/osm/ways.json');
const qa = await readJson('data/raw/osm/stitch-qa.json');
const curated = await readJson('data/tours.curated.json');
const peaks = await readJson('public/data/static/peaks.json');
const regionConfig = await readJson('data/regions.config.json');
const regions = buildRegions(
  await readJson('data/raw/regions/DE-BY_micro-regions.geojson'),
  await readJson('data/raw/regions/names.de.json'),
  regionConfig.regions,
);

const qaById = new Map(qa.candidates.map((c) => [c.id, c]));

function boxOf(candidate) {
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const way of candidate.ways) {
    for (const node of way.nodes) {
      west = Math.min(west, node.lon); east = Math.max(east, node.lon);
      south = Math.min(south, node.lat); north = Math.max(north, node.lat);
    }
  }
  return { west: west - MARGIN_DEG, east: east + MARGIN_DEG, south: south - MARGIN_DEG, north: north + MARGIN_DEG };
}

function nearestPeak(x, z) {
  let best = null, bestD = SUMMIT_SNAP_M;
  for (const peak of peaks) {
    const d = Math.hypot(peak.x - x, peak.z - z);
    if (d < bestD) { bestD = d; best = peak; }
  }
  return best && { peak: best, dist_m: Math.round(bestD) };
}

/** Simplified [[lon, lat], ...] with five decimals. */
function tidyLine(line) {
  const model = line.map(([lon, lat]) => toModel(lon, lat));
  const tolerance = LINE_TOLERANCE_M / groundScale(line[0][1]);
  return simplifyLine(model, tolerance).map(([x, z]) => toLonLat(x, z).map((v) => +v.toFixed(5)));
}

const tours = [];
const skipped = [];
for (const candidate of tourCandidates(relations, ways)) {
  const info = qaById.get(candidate.id);
  const flags = info?.flags ?? [];
  const override = curated.overrides?.[candidate.id] ?? {};
  const choice = selectCandidate({ id: candidate.id, name: candidate.name, flags, length_m: info?.length_m ?? 0 }, curated);
  if (!choice.take) {
    skipped.push({ id: candidate.id, name: candidate.name, reason: choice.reason });
    continue;
  }

  const { data, grid } = await loadGrid(boxOf(candidate), DETAIL_ZOOM);
  const hf = createHeightfield({ data, grid });
  const eleAt = (lon, lat) => hf.heightAtLonLat(lon, lat);
  const opts = override.maxGap_m ? { maxGap_m: override.maxGap_m } : {};
  const summitLine = stitchRelation(candidate.ways, { ...opts, eleAt });
  const fullLine = stitchRelation(candidate.ways, opts);

  let mode = override.mode;
  if (!mode) {
    const heights = fullLine.line.map(([lon, lat]) => eleAt(lon, lat));
    const top = heights.indexOf(Math.max(...heights.filter(Number.isFinite)));
    mode = isRoundTrip(summitLine.length_m, fullLine.length_m, top / Math.max(1, heights.length - 1)) ? 'full' : 'summit';
  }
  const stitched = mode === 'full' ? fullLine : summitLine;
  if (stitched.line.length < 2) {
    skipped.push({ id: candidate.id, name: candidate.name, reason: 'no line after stitching' });
    continue;
  }
  const line = orientUphill(stitched.line, hf);
  const figures = tourProfile(line, hf, { regions });
  if (!figures.top) {
    skipped.push({ id: candidate.id, name: candidate.name, reason: 'outside the terrain' });
    continue;
  }
  if (figures.ascent_m < MIN_TOUR_ASCENT_M && choice.reason !== 'included by hand') {
    skipped.push({ id: candidate.id, name: candidate.name, reason: `climbs less than ${MIN_TOUR_ASCENT_M} m` });
    continue;
  }

  const shares = regionShares(figures.profile);
  const regionShare = Object.fromEntries(
    Object.entries(shares).filter(([index]) => index !== '0').map(([index, share]) => [REGION_IDS[index - 1], share]),
  );
  const regionId = Object.entries(regionShare).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  if (!regionId) {
    skipped.push({ id: candidate.id, name: candidate.name, reason: 'no avalanche region along the line' });
    continue;
  }

  const snap = nearestPeak(figures.top.x, figures.top.z);
  const kind = flagNames(flags).includes('piste-tour') ? 'piste' : mode === 'full' ? 'rundtour' : 'gipfel';
  tours.push({
    id: candidate.id,
    name: override.name ?? cleanTourName(candidate.name),
    osmName: candidate.name,
    kind, // 'gipfel' summit tour, 'rundtour' round trip or traverse, 'piste' ascent along groomed runs
    difficulty: override.difficulty ?? mapDifficulty(candidate.tags['piste:difficulty']),
    description: candidate.tags.description ?? null,
    bergfex_url: override.bergfex_url ?? null,
    osm_url: info?.osm_url ?? null,
    regionId,
    regions: regionShare,
    start: figures.start,
    end: figures.end,
    summit: {
      lon: figures.top.lon, lat: figures.top.lat, x: figures.top.x, z: figures.top.z,
      // a named summit carries its surveyed elevation; the terrain grid reads sharp summits too low
      ele_m: snap ? snap.peak.ele_m : figures.top.ele_m,
      name: snap ? snap.peak.name : null,
      index: figures.top.index,
    },
    length_m: figures.length_m,
    ascent_m: figures.ascent_m,
    descent_m: figures.descent_m,
    minEle_m: figures.minEle_m,
    maxEle_m: figures.maxEle_m,
    line: tidyLine(line),
    variants: stitched.variants.filter((v) => v.length > 1).map(tidyLine),
    profile: figures.profile,
    qa: { flags, gaps: stitched.gaps.length, fragments: stitched.fragments, mode, selectedBy: choice.reason },
  });
}

// Same display name twice: tell them apart by length.
const byName = new Map();
for (const tour of tours) byName.set(tour.name, [...(byName.get(tour.name) ?? []), tour]);
for (const [, group] of byName) {
  if (group.length > 1) for (const tour of group) tour.name = `${tour.name} (${(tour.length_m / 1000).toFixed(1).replace('.', ',')} km)`;
}

// West to east, then by name.
tours.sort((a, b) => REGION_IDS.indexOf(a.regionId) - REGION_IDS.indexOf(b.regionId) || a.name.localeCompare(b.name, 'de'));

await writeFile(resolve(root, 'public/data/static/tours.json'), JSON.stringify(tours) + '\n');

const pad = (s, n) => String(s).padEnd(n).slice(0, n);
console.log(`${pad('region', 9)} ${pad('name', 44)} ${pad('kind', 8)} ${pad('km', 5)} ${pad('Hm', 5)} ${pad('start', 5)} ${pad('top', 5)} summit`);
for (const t of tours) {
  console.log(`${pad(t.regionId, 9)} ${pad(t.name, 44)} ${pad(t.kind, 8)} ${pad((t.length_m / 1000).toFixed(1), 5)} ${pad(t.ascent_m, 5)} ${pad(t.start.ele_m, 5)} ${pad(t.summit.ele_m, 5)} ${t.summit.name ?? '–'}`);
}
const perRegion = Object.fromEntries(REGION_IDS.map((id) => [id, tours.filter((t) => t.regionId === id).length]));
console.log(`\n${tours.length} tours baked; per region: ${JSON.stringify(perRegion)}`);
console.log(`${skipped.length} candidates left out: ${JSON.stringify(Object.entries(skipped.reduce((acc, s) => ({ ...acc, [s.reason.replace(/:.*/, '')]: (acc[s.reason.replace(/:.*/, '')] ?? 0) + 1 }), {})))}`);
