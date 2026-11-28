// Rules for turning OpenStreetMap tour candidates into the curated tour set. Pure: no three.js, no DOM.

/** Candidates carrying one of these QA flags are left out unless `include` names them. */
export const EXCLUDE_FLAGS = Object.freeze([
  'short', 'unnamed', 'mostly-abroad', 'outside-regions', 'duplicate-of', 'part-of', 'descent', 'multi-fragment', 'child-of',
]);
/** Shorter candidates are connectors between routes rather than tours. */
export const MIN_TOUR_LENGTH_M = 2000;
/** Routes that climb less are links between huts and valleys, not tours. */
export const MIN_TOUR_ASCENT_M = 300;

const DIFFICULTY = {
  novice: 'leicht', easy: 'leicht',
  intermediate: 'mittel',
  advanced: 'schwer', expert: 'schwer', freeride: 'schwer', extreme: 'schwer',
};

/** OSM `piste:difficulty` -> 'leicht' | 'mittel' | 'schwer' | null. */
export const mapDifficulty = (value) => DIFFICULTY[value] ?? null;

/** Display name from an OSM route name: drops "Skitour", "Skiroute", numbering and tidies separators. */
export function cleanTourName(name) {
  if (typeof name !== 'string') return '';
  let s = name.trim().replace(/\s+/g, ' ');
  s = s.replace(/^\d+\s*[-–]\s*/, ''); // "11 - Skitour ..."
  s = s.replace(/^(DAV\s+)?(Ski|Schi)(tour(enabend)?|route)\s+/i, (m) => (/abend/i.test(m) ? 'Skitourenabend ' : ''));
  s = s.replace(/^Route\s+/i, '');
  s = s.replace(/\s+(Ski|Schi)tour$/i, '');
  s = s.replace(/\s*-\s*Aufstieg$/i, '');
  s = s.replace(/\s+-\s+|(?<=\S)-(?=\S)(?=[A-ZÄÖÜ])/g, ' – '); // "A - B" and "A-B" between places
  s = s.replace(/\s*\/\s*/g, ' / ');
  return s.trim();
}

/** Flag names without their argument: 'duplicate-of:osm:r1' -> 'duplicate-of'. */
export const flagNames = (flags = []) => flags.map((f) => f.split(':')[0]);

/**
 * Whether a candidate goes into the tour set.
 * @param {{id:string, name:string|null, flags:string[], length_m:number}} candidate
 * @param {{include?:string[], exclude?:Record<string,string>}} curated
 * @returns {{take:boolean, reason:string}}
 */
export function selectCandidate(candidate, curated = {}) {
  if (curated.exclude && candidate.id in curated.exclude) return { take: false, reason: `excluded by hand: ${curated.exclude[candidate.id]}` };
  if (curated.include?.includes(candidate.id)) return { take: true, reason: 'included by hand' };
  if (!candidate.name) return { take: false, reason: 'no name' };
  const hit = flagNames(candidate.flags).find((f) => EXCLUDE_FLAGS.includes(f));
  if (hit) return { take: false, reason: `flag ${hit}` };
  if (candidate.length_m < MIN_TOUR_LENGTH_M) return { take: false, reason: `shorter than ${MIN_TOUR_LENGTH_M} m` };
  return { take: true, reason: 'rule' };
}

/**
 * A stitched network is a round trip or traverse (keep the whole line) rather than a summit tour
 * (line from the lowest end to the highest point) when the whole line is much longer than the
 * way up and its highest point lies well inside it.
 * @param {number} summitLength_m length of the lowest-end-to-highest-point line
 * @param {number} fullLength_m length of the longest line through the network
 * @param {number} topPosition position of the highest point along the full line, 0..1
 */
export function isRoundTrip(summitLength_m, fullLength_m, topPosition) {
  return fullLength_m >= 1.5 * summitLength_m && topPosition > 0.15 && topPosition < 0.85;
}
