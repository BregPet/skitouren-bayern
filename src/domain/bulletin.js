// CAAML v6 avalanche bulletin (lawinen-warnung.eu, ALBINA export) -> BulletinSet, its validity
// status and the float texture the terrain shader reads. Pure: no three.js, no DOM.
//
// Parsing is tolerant by design: a feed is never trusted to be complete. Unknown shapes degrade to
// rating 0 or are skipped; nothing in here throws on bad input.

import { REGION_IDS, DEFAULT_TREELINE_M, regionIndex } from './regions.js';
import { SECTORS, TREELINE_BLEND_M, aspectMask } from './classify.js';

/** CAAML v6 `avalancheProblemType` keys in schema order; the packed type index is position + 1. */
export const PROBLEM_TYPES = Object.freeze([
  'new_snow', 'wind_slab', 'persistent_weak_layers', 'wet_snow', 'gliding_snow', 'cornices',
  'no_distinct_avalanche_problem', 'favourable_situation',
]);

const RATING_OF = { low: 1, moderate: 2, considerable: 3, high: 4, very_high: 5, no_snow: 0, no_rating: 0 };
const PERIOD_OF = { all_day: 'all_day', earlier: 'am', later: 'pm' };
const PERIOD_MASK = { am: 1, pm: 2, all_day: 3 };
const PERIODS = ['am', 'pm'];
const ALL_ASPECTS = 255;

const PACK_WIDTH = 16;
const PACK_HEIGHT = REGION_IDS.length + 1;
const PACK_OPEN_M = 1e5;
const PACK_MAX_BANDS = 3;
const PACK_MAX_PROBLEMS = 4;

const isObject = (value) => value !== null && typeof value === 'object';
const listOf = (value) => (Array.isArray(value) ? value : []);

// --- times ---------------------------------------------------------------------------------------

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

const timeMs = (value) => (typeof value === 'string' && ISO_TIME.test(value) ? Date.parse(value) : NaN);
const isoOf = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().replace('.000Z', 'Z') : null);

let berlinFormat = null;
function berlinDay(ms) {
  berlinFormat ??= new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const parts = {};
  for (const { type, value } of berlinFormat.formatToParts(new Date(ms))) parts[type] = value;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// --- texts ---------------------------------------------------------------------------------------

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '',
  auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß',
  ndash: '–', mdash: '—', hellip: '…', deg: '°', euro: '€',
  bdquo: '„', ldquo: '“', rdquo: '”', sbquo: '‚', lsquo: '‘', rsquo: '’', laquo: '«', raquo: '»',
};

function decodeEntity(match, body) {
  if (body[0] !== '#') return Object.hasOwn(ENTITIES, body) ? ENTITIES[body] : match;
  const hex = body[1] === 'x' || body[1] === 'X';
  const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : match;
}

/** Plain text of a bulletin string: tags removed, entities decoded once, paragraphs kept as \n. */
function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>|<\/(?:p|div|li|ul|ol|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, decodeEntity)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\xa0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const joinText = (parts) => parts.map(cleanText).filter(Boolean).join('\n');

function textOf(bulletin) {
  const tendency = Array.isArray(bulletin.tendency) ? bulletin.tendency : [bulletin.tendency];
  return {
    highlights: cleanText(bulletin.avalancheActivity?.highlights) || cleanText(bulletin.highlights),
    activity: cleanText(bulletin.avalancheActivity?.comment),
    snowpack: joinText([bulletin.snowpackStructure?.highlights, bulletin.snowpackStructure?.comment]),
    tendency: joinText(tendency.flatMap((entry) => [entry?.highlights, entry?.comment])),
  };
}

// --- elevation, ratings, bands -------------------------------------------------------------------

/** A missing period means all_day (CAAML default); an unknown one makes the entry unusable. */
function periodOf(value) {
  if (value === undefined || value === null) return 'all_day';
  return typeof value === 'string' && Object.hasOwn(PERIOD_OF, value) ? PERIOD_OF[value] : null;
}

function parseBound(value, treeline_m) {
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'treeline') return { m: treeline_m, treeline: true };
    if (!/^\d+(\.\d+)?$/.test(text)) return null;
    value = Number(text);
  }
  return Number.isFinite(value) ? { m: value, treeline: false } : null;
}

/** CAAML `elevation` -> bounds; a bound that is missing or unreadable is open. */
function parseRange(elevation, treeline_m) {
  const lower = parseBound(elevation?.lowerBound, treeline_m);
  const upper = parseBound(elevation?.upperBound, treeline_m);
  return {
    lower_m: lower ? lower.m : -Infinity,
    upper_m: upper ? upper.m : Infinity,
    lowerTreeline: Boolean(lower?.treeline),
    upperTreeline: Boolean(upper?.treeline),
  };
}

function parseRatings(dangerRatings, treeline_m) {
  const ratings = [];
  for (const entry of listOf(dangerRatings)) {
    if (!isObject(entry)) continue;
    const period = periodOf(entry.validTimePeriod);
    if (!period) continue;
    const known = typeof entry.mainValue === 'string' && Object.hasOwn(RATING_OF, entry.mainValue);
    ratings.push({ rating: known ? RATING_OF[entry.mainValue] : 0, period, ...parseRange(entry.elevation, treeline_m) });
  }
  return ratings;
}

/**
 * Bands of one period, ascending and contiguous from -Infinity to +Infinity. The period's own
 * ratings win; all_day ratings fill what they leave open; what nobody covers gets rating 0.
 * Overlapping ratings of the same kind resolve to the higher one.
 */
function buildBands(ratings, period) {
  const own = ratings.filter((r) => r.period === period);
  const allDay = ratings.filter((r) => r.period === 'all_day');
  const cuts = new Map(); // elevation -> did a "treeline" bound put it there
  for (const r of [...own, ...allDay]) {
    if (Number.isFinite(r.lower_m)) cuts.set(r.lower_m, cuts.get(r.lower_m) || r.lowerTreeline);
    if (Number.isFinite(r.upper_m)) cuts.set(r.upper_m, cuts.get(r.upper_m) || r.upperTreeline);
  }
  const edges = [-Infinity, ...[...cuts.keys()].sort((a, b) => a - b), Infinity];
  const bands = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const lower_m = edges[i];
    const upper_m = edges[i + 1];
    const highest = (list) => {
      let best = -1;
      for (const r of list) if (r.lower_m <= lower_m && r.upper_m >= upper_m && r.rating > best) best = r.rating;
      return best;
    };
    let rating = highest(own);
    if (rating < 0) rating = highest(allDay);
    if (rating < 0) rating = 0;
    const upperTreeline = Boolean(cuts.get(upper_m));
    const previous = bands.at(-1);
    if (previous && previous.rating === rating) {
      previous.upper_m = upper_m;
      previous.upperTreeline = upperTreeline;
    } else {
      bands.push({ lower_m, upper_m, rating, lowerTreeline: Boolean(cuts.get(lower_m)), upperTreeline });
    }
  }
  return bands;
}

const maxRating = (bands) => bands.reduce((max, band) => Math.max(max, band.rating), 0);

// --- problems ------------------------------------------------------------------------------------

const enumOrNull = (value) => (typeof value === 'string' && value !== '' ? value : null);

/**
 * Problems in feed order. Entries without a problem type are skipped; an unknown type is kept
 * verbatim. A problem listed with identical content for both day halves becomes one all_day entry.
 */
function parseProblems(avalancheProblems, treeline_m) {
  const byContent = new Map();
  for (const entry of listOf(avalancheProblems)) {
    if (!isObject(entry) || typeof entry.problemType !== 'string' || entry.problemType.trim() === '') continue;
    const period = periodOf(entry.validTimePeriod);
    if (!period) continue;
    // No aspect list: unrestricted, like a missing elevation. A list counts as given, even if empty.
    const mask = Array.isArray(entry.aspects) ? aspectMask(entry.aspects) : ALL_ASPECTS;
    const problem = {
      type: entry.problemType.trim(),
      aspects: SECTORS.filter((_, i) => (mask >> i) & 1),
      aspectMask: mask,
      ...parseRange(entry.elevation, treeline_m),
      period,
      stability: enumOrNull(entry.snowpackStability),
      frequency: enumOrNull(entry.frequency),
      size: Number.isFinite(entry.avalancheSize) ? entry.avalancheSize : null,
    };
    const key = JSON.stringify([
      problem.type, mask, problem.lower_m, problem.upper_m, problem.lowerTreeline, problem.upperTreeline,
      problem.stability, problem.frequency, problem.size,
    ]);
    const twin = byContent.get(key);
    if (!twin) byContent.set(key, problem);
    else if (twin.period !== period) twin.period = 'all_day';
  }
  return [...byContent.values()];
}

const hasSplit = (entries) =>
  listOf(entries).some((e) => isObject(e) && (e.validTimePeriod === 'earlier' || e.validTimePeriod === 'later'));

// --- public API ----------------------------------------------------------------------------------

function treelines(regions) {
  const known = new Map();
  if (!Array.isArray(regions)) {
    for (const id of REGION_IDS) known.set(id, DEFAULT_TREELINE_M);
    return known;
  }
  for (const region of regions) {
    if (!isObject(region) || typeof region.id !== 'string') continue;
    known.set(region.id, Number.isFinite(region.treeline_m) ? region.treeline_m : DEFAULT_TREELINE_M);
  }
  return known;
}

/**
 * CAAML v6 JSON -> BulletinSet (see CONTRACT.md). Only regions that are both in the feed and in
 * `regions` appear. Each RegionBulletin also carries `treeline_m`, the value used for "treeline".
 * @param {object} caaml parsed feed, `{ bulletins: [...] }`
 * @param {Array<{id:string, treeline_m:number}>} [regions] Region[]; default: REGION_IDS at DEFAULT_TREELINE_M
 */
export function normalizeBulletin(caaml, regions) {
  const known = treelines(regions);
  const set = { publicationTime: null, validFrom: null, validTo: null, day: null, hasDaytimeSplit: false, regions: {} };
  const publishedAt = new Map();
  let latestPublication = -Infinity;
  let firstStart = Infinity;
  let lastEnd = -Infinity;
  let mainDate = null;

  for (const bulletin of listOf(caaml?.bulletins)) {
    if (!isObject(bulletin)) continue;
    const publication = timeMs(bulletin.publicationTime);
    const start = timeMs(bulletin.validTime?.startTime);
    const end = timeMs(bulletin.validTime?.endTime);
    if (publication > latestPublication) latestPublication = publication;
    if (start < firstStart) firstStart = start;
    if (end > lastEnd) lastEnd = end;
    const main = bulletin.customData?.ALBINA?.mainDate;
    if (typeof main === 'string' && ISO_DAY.test(main) && (mainDate === null || main > mainDate)) mainDate = main;

    let text = null;
    for (const entry of listOf(bulletin.regions)) {
      const id = entry?.regionID;
      if (typeof id !== 'string' || !known.has(id)) continue;
      if (Object.hasOwn(set.regions, id) && !(publication > publishedAt.get(id))) continue;
      const treeline_m = known.get(id);
      const ratings = parseRatings(bulletin.dangerRatings, treeline_m);
      const bands = { am: buildBands(ratings, 'am'), pm: buildBands(ratings, 'pm') };
      text ??= textOf(bulletin);
      set.regions[id] = {
        regionId: id,
        bulletinId: ['string', 'number'].includes(typeof bulletin.bulletinID) ? String(bulletin.bulletinID) : '',
        treeline_m,
        bands,
        max: { am: maxRating(bands.am), pm: maxRating(bands.pm) },
        problems: parseProblems(bulletin.avalancheProblems, treeline_m),
        text: { ...text },
      };
      publishedAt.set(id, publication);
      if (hasSplit(bulletin.dangerRatings) || hasSplit(bulletin.avalancheProblems)) set.hasDaytimeSplit = true;
    }
  }

  set.publicationTime = isoOf(latestPublication);
  set.validFrom = isoOf(firstStart);
  set.validTo = isoOf(lastEnd);
  set.day = mainDate ?? (Number.isFinite(lastEnd) ? berlinDay(lastEnd) : null);
  return set;
}

/**
 * 'none' without a bulletin (null, or a set without regions), 'archive' for a deliberately loaded
 * old day, otherwise 'current' while now <= validTo and 'expired' after that.
 */
export function bulletinStatus(set, now, options) {
  if (!isObject(set) || !isObject(set.regions) || Object.keys(set.regions).length === 0) return 'none';
  if (options?.archive) return 'archive';
  const end = timeMs(set.validTo);
  const at = now instanceof Date ? now.getTime() : NaN;
  return at <= end ? 'current' : 'expired';
}

const finiteOr = (value, fallback) => (Number.isFinite(value) ? value : fallback);
const ratingOfBand = (band) => (Number.isInteger(band.rating) && band.rating >= 0 && band.rating <= 5 ? band.rating : 0);

/**
 * At most `limit` bands for the texture. Neighbours are merged lowest-rated pair first and take
 * the higher rating, so the highest-rated bands keep their boundaries and nothing is understated.
 */
function reduceBands(bands, limit) {
  const out = [];
  const push = (band) => {
    const previous = out.at(-1);
    if (previous && previous.rating === band.rating) {
      previous.upper_m = band.upper_m;
      previous.upperTreeline = band.upperTreeline;
    } else out.push(band);
  };
  for (const band of listOf(bands)) if (isObject(band)) push({ ...band, rating: ratingOfBand(band) });
  while (out.length > limit) {
    let at = 0;
    let lowest = Infinity;
    for (let i = 0; i + 1 < out.length; i++) {
      const score = Math.max(out[i].rating, out[i + 1].rating) * 10 + Math.min(out[i].rating, out[i + 1].rating);
      if (score < lowest) {
        lowest = score;
        at = i;
      }
    }
    const rest = out.splice(at);
    const [a, b] = rest;
    push({ ...a, upper_m: b.upper_m, upperTreeline: b.upperTreeline, rating: Math.max(a.rating, b.rating) });
    for (const band of rest.slice(2)) push(band);
  }
  return out;
}

/**
 * BulletinSet -> RGBA float texture, 16 texels wide, one row per region index (row 0 stays zero).
 * Texel layout: see "packBulletin" in CONTRACT.md. Open bounds are written as -1e5 / +1e5.
 * @returns {{data: Float32Array, width: 16, height: 11}}
 */
export function packBulletin(set) {
  const data = new Float32Array(PACK_WIDTH * PACK_HEIGHT * 4);
  const entries = isObject(set) && isObject(set.regions) ? Object.entries(set.regions) : [];
  for (const [id, rb] of entries) {
    const row = regionIndex(id);
    if (row === 0 || !isObject(rb)) continue;
    const put = (texel, r, g, b, a) => data.set([r, g, b, a], (row * PACK_WIDTH + texel) * 4);
    const blend = (isTreeline) => (isTreeline ? TREELINE_BLEND_M : 0);

    const counts = PERIODS.map((period, p) => {
      const bands = reduceBands(rb.bands?.[period], PACK_MAX_BANDS);
      bands.forEach((band, k) => {
        put(p * PACK_MAX_BANDS + k, finiteOr(band.lower_m, -PACK_OPEN_M), band.rating, blend(band.lowerTreeline), 1);
      });
      return bands.length;
    });

    const problems = listOf(rb.problems).filter(isObject).slice(0, PACK_MAX_PROBLEMS);
    problems.forEach((problem, k) => {
      put(6 + 2 * k, finiteOr(problem.aspectMask, 0), finiteOr(problem.lower_m, -PACK_OPEN_M),
        finiteOr(problem.upper_m, PACK_OPEN_M), PROBLEM_TYPES.indexOf(problem.type) + 1);
      put(7 + 2 * k, Object.hasOwn(PERIOD_MASK, problem.period) ? PERIOD_MASK[problem.period] : 0,
        blend(problem.lowerTreeline), blend(problem.upperTreeline), 1);
    });

    put(14, counts[0], counts[1], problems.length, finiteOr(rb.treeline_m, DEFAULT_TREELINE_M));
    put(15, finiteOr(rb.max?.am, 0), finiteOr(rb.max?.pm, 0), 0, 0);
  }
  return { data, width: PACK_WIDTH, height: PACK_HEIGHT };
}
