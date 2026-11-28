// The facts on a tour's condition card: what the bulletin, the snow stations and the weather say
// for this route. Pure: no three.js, no DOM. It states facts side by side; it never rates a tour.

import { REGION_IDS } from './regions.js';
import { SECTORS, PROBLEM_MIN_SLOPE_DEG, sectorOfAspect, ratingAt, problemApplies } from './classify.js';
import { bulletinStatus } from './bulletin.js';
import { snowAt, snowSkill, usableStations } from './snow.js';

/** Regions that carry less of the route than this are left off the card. */
export const MIN_REGION_SHARE = 0.05;
/** Stations farther away than this are not listed as neighbours. */
export const STATION_RADIUS_KM = 25;
/** How many metres of elevation difference count like one kilometre of distance when ranking stations. */
const ELE_PER_KM = 150;

const open = (v, fallback) => (v === null || v === undefined || !Number.isFinite(v) ? fallback : v);
const share = (count, total) => (total > 0 ? +(count / total).toFixed(3) : 0);

/** The band of a region bulletin that holds an elevation, or null. */
function bandAt(regionBulletin, period, ele_m) {
  for (const band of regionBulletin.bands?.[period] ?? []) {
    if (ele_m >= open(band.lower_m, -Infinity) && ele_m < open(band.upper_m, Infinity)) return band;
  }
  return null;
}

/** Terrain along the route, independent of any bulletin. */
export function terrainFacts(tour) {
  const { slope, corridorSlope, aspect } = tour.profile;
  const n = slope.length;
  const all = new Array(8).fill(0);
  const steep = new Array(8).fill(0);
  let s30 = 0, s35 = 0, s40 = 0, maxOwn = 0, maxCorridor = 0;
  for (let i = 0; i < n; i++) {
    const sector = sectorOfAspect(aspect[i]);
    const c = corridorSlope[i] ?? 0;
    if (sector >= 0) {
      all[sector]++;
      if (c >= PROBLEM_MIN_SLOPE_DEG) steep[sector]++;
    }
    if (c >= 30) s30++;
    if (c >= 35) s35++;
    if (c >= 40) s40++;
    if ((slope[i] ?? 0) > maxOwn) maxOwn = slope[i];
    if (c > maxCorridor) maxCorridor = c;
  }
  return {
    samples: n,
    /** share of the route per aspect sector (N, NE, ... NW), by the terrain's aspect at the sample */
    aspectShare: all.map((v) => share(v, n)),
    /** the same, counting only samples with terrain of 30 degrees or more within 100 m */
    steepAspectShare: steep.map((v) => share(v, n)),
    /** share of the route with terrain of at least 30 / 35 / 40 degrees within 100 m */
    corridorShare: { 30: share(s30, n), 35: share(s35, n), 40: share(s40, n) },
    maxSlopeDeg: maxOwn,
    maxCorridorSlopeDeg: maxCorridor,
  };
}

function periodFacts(tour, set, period) {
  const { ele, aspect, corridorSlope, region } = tour.profile;
  const n = ele.length;
  const perRegion = new Map(); // region id -> { samples, bands: Map, problems: Map, noData }
  let maxRating = 0, rated = 0;
  for (let i = 0; i < n; i++) {
    const id = REGION_IDS[region[i] - 1];
    if (!id || ele[i] === null) continue;
    let entry = perRegion.get(id);
    if (!entry) perRegion.set(id, (entry = { samples: 0, bands: new Map(), problems: new Map(), bulletin: set.regions[id] ?? null }));
    entry.samples++;
    const rb = entry.bulletin;
    if (!rb) continue;
    const rating = ratingAt(rb, period, ele[i]);
    const band = bandAt(rb, period, ele[i]);
    if (band) {
      const key = `${band.lower_m}|${band.upper_m}`;
      const b = entry.bands.get(key) ?? { band, samples: 0 };
      b.samples++;
      entry.bands.set(key, b);
    }
    if (rating > 0) rated++;
    if (rating > maxRating) maxRating = rating;
    const sector = sectorOfAspect(aspect[i]);
    rb.problems.forEach((problem, index) => {
      if (problem.period !== 'all_day' && problem.period !== period) return;
      const p = entry.problems.get(index) ?? { problem, inElevation: 0, inAspect: 0, steep: 0, steepest: 0 };
      entry.problems.set(index, p);
      if (!problemApplies(problem, period, { ele_m: ele[i] })) return;
      p.inElevation++;
      if (!problemApplies(problem, period, { ele_m: ele[i], sector })) return;
      p.inAspect++;
      const c = corridorSlope[i] ?? 0;
      if (c >= PROBLEM_MIN_SLOPE_DEG) {
        p.steep++;
        if (c > p.steepest) p.steepest = c;
      }
    });
  }
  const regions = [];
  for (const [id, entry] of perRegion) {
    if (entry.samples / n < MIN_REGION_SHARE) continue;
    regions.push({
      regionId: id,
      share: share(entry.samples, n),
      hasBulletin: !!entry.bulletin,
      max: entry.bulletin ? entry.bulletin.max?.[period] ?? null : null, // the region's highest rating, on or off the route
      bands: [...entry.bands.values()]
        .sort((a, b) => open(a.band.lower_m, -Infinity) - open(b.band.lower_m, -Infinity))
        .map(({ band, samples }) => ({
          from_m: open(band.lower_m, null),
          to_m: open(band.upper_m, null),
          rating: band.rating,
          fromTreeline: !!band.lowerTreeline,
          toTreeline: !!band.upperTreeline,
          share: share(samples, n), // share of the whole route inside this band
        })),
      problems: [...entry.problems.values()].map((p) => ({
        type: p.problem.type,
        aspects: p.problem.aspects,
        lower_m: open(p.problem.lower_m, null),
        upper_m: open(p.problem.upper_m, null),
        lowerTreeline: !!p.problem.lowerTreeline,
        upperTreeline: !!p.problem.upperTreeline,
        period: p.problem.period,
        shareInElevation: share(p.inElevation, n), // route inside the problem's elevation range
        shareInAspect: share(p.inAspect, n), // ... and on one of its aspects
        shareSteep: share(p.steep, n), // ... and with terrain of 30 degrees or more within 100 m
        steepestAffectedDeg: p.steepest || null,
      })),
    });
  }
  regions.sort((a, b) => b.share - a.share);
  return { maxRating: rated ? maxRating : null, regions };
}

function nearestStations(tour, stations, now, limit = 3) {
  const anchors = [tour.start, tour.summit].filter(Boolean);
  const ranked = [];
  for (const s of usableStations(stations, { now })) {
    let best = null;
    for (const a of anchors) {
      const dist_km = Math.hypot(s.x - a.x, s.z - a.z) / 1000;
      const score = dist_km + Math.abs(s.ele_m - a.ele_m) / ELE_PER_KM;
      if (!best || score < best.score) best = { dist_km, score };
    }
    if (best && best.dist_km <= STATION_RADIUS_KM) ranked.push({ s, ...best });
  }
  ranked.sort((a, b) => a.score - b.score);
  return ranked.slice(0, limit).map(({ s, dist_km }) => ({
    id: s.id, name: s.name, operator: s.operator, ele_m: s.ele_m, regionId: s.regionId,
    dist_km: +dist_km.toFixed(1), hs_cm: s.hs_cm, hs24_cm: s.hs24_cm, hs48_cm: s.hs48_cm, hs72_cm: s.hs72_cm,
    ta_c: s.ta_c, wind_kmh: s.wind_kmh, gust_kmh: s.gust_kmh, windDir_deg: s.windDir_deg, time: s.time, age_h: s.age_h,
  }));
}

function snowPoint(model, point) {
  if (!model || !point || point.ele_m === null) return null;
  const { hs_cm, conf, extrapolated } = snowAt(model, point.x, point.z, point.ele_m);
  return { ele_m: point.ele_m, hs_cm: Math.round(hs_cm), conf: +conf.toFixed(2), extrapolated };
}

/**
 * @param {object} tour Tour (see CONTRACT.md)
 * @param {{bulletin?:object|null, archive?:boolean, snowModel?:object|null, stations?:object[],
 *   weather?:object|null, now?:Date}} input
 *   `bulletin` is a BulletinSet or null, `weather` the summarizeWeather result for the summit
 * @returns {object} CardData
 */
export function tourConditions(tour, { bulletin = null, archive = false, snowModel = null, stations = [], weather = null, now = new Date() } = {}) {
  const status = bulletinStatus(bulletin, now, { archive });
  const hasBulletin = status !== 'none' && !!bulletin;
  const am = hasBulletin ? periodFacts(tour, bulletin, 'am') : null;
  const pm = hasBulletin ? periodFacts(tour, bulletin, 'pm') : null;

  // Does anything on this route depend on the assumed treeline elevation?
  let treelineAssumed_m = null;
  if (hasBulletin) {
    for (const period of [am, pm]) {
      for (const region of period.regions) {
        const usesTreeline = region.bands.some((b) => b.fromTreeline || b.toTreeline)
          || region.problems.some((p) => p.lowerTreeline || p.upperTreeline);
        if (usesTreeline) treelineAssumed_m = bulletin.regions[region.regionId]?.treeline_m ?? treelineAssumed_m;
      }
    }
  }

  const skill = snowSkill(snowModel, stations, { now });
  const start = snowPoint(snowModel, tour.start);
  const summit = snowPoint(snowModel, tour.summit && { ...tour.summit, ele_m: tour.maxEle_m ?? tour.summit.ele_m });

  return {
    tourId: tour.id,
    terrain: terrainFacts(tour),
    bulletin: {
      status, // 'none' | 'current' | 'expired' | 'archive'
      day: bulletin?.day ?? null,
      validFrom: bulletin?.validFrom ?? null,
      validTo: bulletin?.validTo ?? null,
      publicationTime: bulletin?.publicationTime ?? null,
      hasDaytimeSplit: !!bulletin?.hasDaytimeSplit,
      treelineAssumed_m,
      am,
      pm,
    },
    snow: {
      start,
      summit,
      mae_cm: skill.mae_cm,
      relError: skill.relError === null ? null : +skill.relError.toFixed(2),
      stationsInFit: snowModel?.n ?? 0,
      stations: nearestStations(tour, stations, now),
    },
    weather,
  };
}

export { SECTORS };
