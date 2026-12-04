// State and data -> exactly what the interface prints. Pure: no DOM, no clock, no network.
// The components in src/app/ui/ only print this view model and send actions.
//
//   buildViewModel(state, data) -> { header, bulletin, layers, tours, card, station, readout, footer }
//
// Everything in the result is a string, a number, a boolean, null or a plain array/object of those,
// so a component can compare JSON.stringify(part) with the last one it printed.

import { DANGER_COLORS, SNOW_COLORS, SNOW_CLASSES_CM, SLOPE_COLORS, SLOPE_CLASSES_DEG, ratingAt } from '../domain/classify.js';
import { bulletinStatus } from '../domain/bulletin.js';
import { snowAt } from '../domain/snow.js';
import {
  DASH, NBSP, fmtNumber, fmtInt, fmtEle, fmtEleRange, fmtAscent, fmtLength, fmtKm, fmtPercent, fmtCm, fmtDeltaCm,
  fmtTemp, fmtTempRange, fmtSpeed, fmtDeg, fmtVisibility, fmtAge, fmtAgeSince, aspectName, fmtWind,
  berlinDay, fmtClock, fmtDateLong, fmtDateTime, fmtDay,
} from './format.js';
import {
  S, FORMAT, DANGER_NAMES, NON_HAZARD_PROBLEMS, KIND_NAMES, DIFFICULTY_NAMES, LAYER_NAMES, LINKS, SECTOR_NAMES, problemName,
} from './strings.de.js';

/** Switches of the "Ebenen" panel, in display order. `orthofoto` only shows if the state carries it. */
export const LAYER_ORDER = Object.freeze(['schnee', 'gefahr', 'gefahrenstellen', 'hangneigung', 'regionen', 'touren', 'gipfel', 'stationen', 'orthofoto']);

/** The tour filter with nothing set. */
export const DEFAULT_FILTER = Object.freeze({ q: '', region: '', kind: '', difficulty: '', ascentMin: null, ascentMax: null });

/** Geometry of the elevation profile (SVG user units). */
export const PROFILE_BOX = Object.freeze({
  width: 340,
  height: 140,
  plot: Object.freeze({ x0: 40, y0: 12, x1: 332, y1: 102 }),
  steep: Object.freeze({ y: 107, h: 5 }),
  axisY: 128,
});

const SOURCE_IDS = ['bulletin', 'stations', 'weather'];
const KINDS = ['gipfel', 'rundtour', 'piste'];
const DIFFICULTIES = ['leicht', 'mittel', 'schwer'];
const SECTOR_CODES = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const PROFILE_MAX_POINTS = 360;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const list = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {});
const text = (v) => (typeof v === 'string' ? v : '');
// Open bounds are -Infinity / +Infinity in a BulletinSet and null after a trip through JSON or CardData.
const lowerOf = (v) => (isNum(v) ? v : null);
const upperOf = (v) => (isNum(v) ? v : null);
const plusMinus = (cm) => `±${NBSP}${fmtCm(Math.round(cm))}`;
const round1 = (v) => Math.round(v * 10) / 10;

function toDate(value) {
  if (value instanceof Date) return value;
  if (typeof value === 'string' || typeof value === 'number') return new Date(value);
  return new Date(NaN);
}

// --- shared wording -------------------------------------------------------------------------------

/** Elevation range in words: "alle Höhenlagen", "über 2.000 m", "oberhalb der Waldgrenze", "1.500 bis 2.000 m". */
function rangeText(lower_m, upper_m, lowerTreeline, upperTreeline) {
  const R = S.bulletin.range;
  const lower = lowerOf(lower_m);
  const upper = upperOf(upper_m);
  if (lower === null && upper === null) return R.all;
  if (lower === null) return upperTreeline ? R.belowTreeline : R.below(fmtEle(upper));
  if (upper === null) return lowerTreeline ? R.aboveTreeline : R.above(fmtEle(lower));
  if (lowerTreeline) return R.treelineTo(fmtEle(upper));
  if (upperTreeline) return R.toTreeline(fmtEle(lower));
  return fmtEleRange(lower, upper);
}

const validRating = (rating) => (Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : 0);
const ratingWord = (rating) => (validRating(rating) ? String(rating) : S.bulletin.noRating);
const ratingLabel = (rating) => (validRating(rating) ? `${rating} ${DANGER_NAMES[rating]}` : S.bulletin.noRating);
const levelText = (rating) => (validRating(rating) ? S.bulletin.level(rating, DANGER_NAMES[rating]) : S.bulletin.levelNone);
const mark = (rating) => ({ rating: validRating(rating), color: DANGER_COLORS[validRating(rating)] ?? null });

/** Bands of a region from the highest elevation down, as coloured marks. */
const marksOf = (bands) => [...list(bands)].reverse().map((band) => mark(band.rating));

/** One line for a region row: "2 oberhalb der Waldgrenze, 1 darunter", "1 unter 1.500 m, 2 darüber". */
function bandsLine(bands) {
  const B = S.bulletin;
  if (bands.length === 0) return B.regionNoBulletin;
  if (bands.length === 1) return B.bandsAll(ratingWord(bands[0].rating));
  if (bands.length === 2) {
    const [low, high] = bands;
    if (low.upperTreeline) return B.bandsTreeline(ratingWord(high.rating), ratingWord(low.rating));
    return B.bandsSplit(ratingWord(low.rating), fmtEle(low.upper_m), ratingWord(high.rating));
  }
  return bands.map((band, i) => {
    let range;
    if (i === 0) range = band.upperTreeline ? B.range.belowTreeline : B.range.below(fmtEle(band.upper_m));
    else if (i === bands.length - 1) range = band.lowerTreeline ? B.range.aboveTreeline : B.range.above(fmtEle(band.lower_m));
    else {
      range = B.bandBetween(
        band.lowerTreeline ? B.bandFromTreeline : fmtEle(band.lower_m),
        band.upperTreeline ? B.bandToTreeline : fmtEle(band.upper_m),
      );
    }
    return B.bandPart(ratingWord(band.rating), range);
  }).join(', ');
}

const aspectFlags = (aspects) => SECTOR_CODES.map((code) => list(aspects).includes(code));

function aspectsText(aspects) {
  const flags = aspectFlags(aspects);
  const count = flags.filter(Boolean).length;
  if (count === 8) return S.bulletin.aspectsAll;
  if (count === 0) return S.bulletin.aspectsNone;
  return flags.map((on, i) => (on ? SECTOR_NAMES[i] : null)).filter(Boolean).join(', ');
}

const isHazard = (type) => !NON_HAZARD_PROBLEMS.includes(type);

/** New snow from the model: whole centimetres from 10 cm, one decimal below, plain "0 cm" for none. */
const newSnowText = (cm) => (isNum(cm) ? fmtCm(cm, cm > 0 && cm < 10 ? 1 : 0) : DASH);

// --- header ---------------------------------------------------------------------------------------

function sourceChip(id, source, ctx) {
  const H = S.header;
  const src = obj(source);
  const state = ['loading', 'ok', 'stale', 'error', 'missing'].includes(src.state) ? src.state : 'loading';
  const error = text(src.error).trim();
  let stateText = H.states[state];
  let tone = { loading: 'busy', ok: 'ok', stale: 'warn', error: 'error', missing: 'off' }[state];
  let detail = null;
  if (state === 'stale') detail = H.staleReason(error);
  else if (state === 'error') detail = H.errorReason(error);
  else if (state === 'missing') detail = H.missingReason[id];
  else if (state === 'ok' && id === 'bulletin' && ctx.bulletinStatus === 'archive') {
    stateText = H.states.archive;
    tone = 'warn';
    detail = H.archiveReason;
  } else if (state === 'ok' && id === 'bulletin' && ctx.bulletinStatus === 'expired') {
    stateText = S.bulletin.badge.expired;
    tone = 'warn';
    detail = H.expiredReason;
  }
  const stand = fmtDateTime(src.fetchedAt, ctx.now);
  return {
    id, label: H.sources[id], state, stateText, tone, detail,
    standText: stand === DASH ? H.noStand : H.stand(stand),
  };
}

function headerVm(ctx) {
  const sources = SOURCE_IDS.map((id) => sourceChip(id, ctx.sources[id], ctx));
  const date = fmtDateLong(ctx.now);
  return {
    title: S.app.title,
    dateText: date === DASH ? '' : date,
    refresh: { label: S.header.refresh, busyLabel: S.header.refreshBusy, busy: sources.some((s) => s.state === 'loading') },
    sourcesLabel: S.header.sourcesLabel,
    sources,
  };
}

// --- Lawinenlage ----------------------------------------------------------------------------------

function problemVm(problem, index, showPeriod) {
  const flags = aspectFlags(problem.aspects);
  const aspects = aspectsText(problem.aspects);
  return {
    key: `${text(problem.type)}-${index}`,
    type: text(problem.type),
    name: problemName(problem.type),
    hazard: isHazard(problem.type),
    aspects: flags,
    aspectsText: aspects,
    roseLabel: S.bulletin.roseLabel(aspects),
    range: rangeText(problem.lower_m, problem.upper_m, problem.lowerTreeline, problem.upperTreeline),
    when: showPeriod ? S.bulletin.problemPeriod[problem.period] ?? null : null,
  };
}

function regionWeather(summary) {
  if (!summary || typeof summary !== 'object') return null;
  const W = S.bulletin.weatherRows;
  const now = obj(summary.current);
  const rows = [
    { label: W.temp, value: fmtTemp(now.temp_c, 0) },
    { label: W.freezing, value: fmtEle(now.freezingLevel_m) },
    { label: W.wind, value: fmtWind(now.wind700_kmh, now.windDir700_deg) },
    ...[24, 48].map((total) => {
      const window = summary[`next${total}`];
      const hours = window?.partialHours?.snowfall_cm ?? window?.hours ?? 0;
      const period = hours < total ? S.card.weather.coveredHours(hours, total) : `${total} h`;
      return { label: W.snow(period), value: hours ? newSnowText(window.snowfall_cm) : DASH };
    }),
  ];
  if (rows.every((row) => row.value === DASH)) {
    return { title: S.bulletin.weatherHeading, source: S.card.weather.none, rows: [] };
  }
  return { title: S.bulletin.weatherHeading, source: S.bulletin.weatherSource, rows };
}

function regionDetail(region, rb, ctx) {
  const B = S.bulletin;
  const base = { id: region.id, name: region.name };
  const weather = regionWeather(obj(ctx.data.weatherByRegion)[region.id]);
  if (!rb) {
    return { ...base, hasBulletin: false, noDataText: B.regionNoData, bands: [], treelineNote: null, problems: [], noProblemsText: null, lead: null, texts: [], weather };
  }
  const bands = list(rb.bands?.[ctx.period]);
  const problems = list(rb.problems).filter((p) => p && (p.period === 'all_day' || p.period === ctx.period));
  const usesTreeline = bands.some((b) => b.lowerTreeline || b.upperTreeline) || problems.some((p) => p.lowerTreeline || p.upperTreeline);
  const texts = ['activity', 'snowpack', 'tendency']
    .map((id) => ({ id, title: B.text[id], text: text(rb.text?.[id]) }))
    .filter((t) => t.text !== '');
  return {
    ...base,
    hasBulletin: true,
    noDataText: null,
    bandsHeading: B.bandsHeading,
    bands: [...bands].reverse().map((band) => ({
      ...mark(band.rating),
      name: DANGER_NAMES[validRating(band.rating)],
      level: levelText(band.rating),
      range: rangeText(band.lower_m, band.upper_m, band.lowerTreeline, band.upperTreeline),
    })),
    treelineNote: usesTreeline ? B.treelineNote(fmtEle(rb.treeline_m ?? region.treeline_m)) : null,
    problemsHeading: B.problemsHeading,
    problems: problems.map((p, i) => problemVm(p, i, ctx.hasSplit)),
    noProblemsText: problems.length ? null : B.noProblems,
    lead: text(rb.text?.highlights) || null,
    textHeading: B.textHeading,
    texts,
    weather,
  };
}

function bulletinVm(ctx) {
  const B = S.bulletin;
  const set = ctx.set;
  const source = obj(ctx.sources.bulletin);
  let status = ctx.bulletinStatus;
  if (status === 'none' && source.state === 'loading') status = 'loading';
  else if (status === 'none' && source.state === 'error') status = 'error';

  let statusText;
  let note = null;
  if (status === 'current') statusText = B.status.current(fmtDateTime(set.validTo, ctx.now));
  else if (status === 'expired') {
    statusText = B.status.expired(fmtDateTime(set.validTo, ctx.now));
    note = B.status.expiredNote;
  } else if (status === 'archive') {
    statusText = B.status.archive(fmtDay(set.day, { year: true }));
    note = B.status.archiveNote;
  } else if (status === 'loading') statusText = B.status.loading;
  else if (status === 'error') {
    statusText = B.status.error;
    note = B.status.errorNote(text(source.error).trim());
  } else {
    statusText = B.status.none;
    note = B.status.noneNote;
  }
  const published = set && ctx.hasBulletin ? fmtDateTime(set.publicationTime, ctx.now) : DASH;

  const regions = ctx.regions.map((region) => {
    const rb = ctx.hasBulletin ? set.regions[region.id] ?? null : null;
    const bands = list(rb?.bands?.[ctx.period]);
    // Without any bulletin the status line above says so once; the rows then carry only the names.
    const line = ctx.hasBulletin ? bandsLine(bands) : '';
    return {
      id: region.id,
      name: region.name,
      selected: region.id === ctx.state.regionId,
      hasBulletin: !!rb,
      max: rb ? validRating(rb.max?.[ctx.period]) : 0,
      marks: marksOf(bands),
      text: line,
    };
  });

  const selected = ctx.regions.find((region) => region.id === ctx.state.regionId) ?? null;
  return {
    title: B.title,
    status,
    tone: { current: 'ok', expired: 'warn', archive: 'warn', none: 'off', loading: 'busy', error: 'error' }[status],
    badge: B.badge[status],
    statusText,
    note,
    publishedText: published === DASH ? null : B.published(published),
    period: {
      label: B.periodLabel,
      value: ctx.period,
      disabled: !ctx.hasSplit,
      note: ctx.hasSplit ? null : ctx.hasBulletin ? B.periodNoSplit : B.periodNoBulletin,
      options: ['am', 'pm'].map((value) => ({ value, label: B.period[value], selected: value === ctx.period })),
    },
    regionsLabel: B.regionsLabel,
    regions,
    detail: selected ? regionDetail(selected, ctx.hasBulletin ? set.regions[selected.id] ?? null : null, ctx) : null,
  };
}

// --- Ebenen ---------------------------------------------------------------------------------------

function layerReason(name, ctx) {
  const R = S.layers.reasons;
  const { data } = ctx;
  if (name === 'gefahr') return ctx.hasBulletin ? null : R.noBulletin;
  if (name === 'gefahrenstellen') {
    if (!ctx.hasBulletin) return R.noBulletin;
    const any = Object.values(ctx.set.regions).some((rb) => list(rb?.problems).some((p) => isHazard(p?.type)));
    return any ? null : R.noHazards;
  }
  if (name === 'schnee') return data.snowModel ? null : R.noSnowModel;
  if (name === 'stationen') return ctx.stations.length ? null : R.noStations;
  if (name === 'touren') return ctx.tours.length ? null : R.noTours;
  if (name === 'gipfel') return Array.isArray(data.peaks) && data.peaks.length === 0 ? R.noPeaks : null;
  return null;
}

const slopeLegend = () => SLOPE_CLASSES_DEG.map((deg, i) => ({
  color: SLOPE_COLORS[i],
  label: i + 1 < SLOPE_CLASSES_DEG.length ? FORMAT.range(fmtInt(deg), fmtDeg(SLOPE_CLASSES_DEG[i + 1])) : S.layers.legend.slopeFrom(fmtDeg(deg)),
}));

function legendsVm(on, ctx) {
  const L = S.layers.legend;
  const legends = [];
  if (on.gefahr) {
    legends.push({
      id: 'gefahr',
      kind: 'swatches',
      title: ctx.hasSplit ? L.dangerPeriod(S.bulletin.period[ctx.period]) : L.danger,
      note: ctx.bulletinStatus === 'expired' ? L.expired : ctx.bulletinStatus === 'archive' ? L.archive : null,
      entries: [1, 2, 3, 4, 5].map((rating) => ({ rating, color: DANGER_COLORS[rating], label: ratingLabel(rating) })),
    });
  }
  if (on.gefahrenstellen) {
    legends.push({ id: 'gefahrenstellen', kind: 'hatch', title: L.hazards, note: L.hazardsNote, entries: [] });
  }
  if (on.schnee) {
    const mae = ctx.data.snowSkill?.mae_cm;
    legends.push({
      id: 'schnee',
      kind: 'ramp',
      title: L.snow,
      note: isNum(mae) ? L.snowNote(plusMinus(mae)) : L.snowNoteNoError,
      entries: SNOW_CLASSES_CM.map((cm, i) => ({
        color: SNOW_COLORS[i],
        label: i + 1 < SNOW_CLASSES_CM.length ? fmtInt(cm) : fmtCm(cm),
      })),
    });
  }
  if (on.hangneigung) {
    legends.push({ id: 'hangneigung', kind: 'swatches', title: L.slope, note: null, entries: slopeLegend() });
  }
  return legends;
}

function layersVm(ctx) {
  const flags = obj(ctx.state.layers);
  const on = {};
  const items = LAYER_ORDER.filter((name) => name !== 'orthofoto' || 'orthofoto' in flags).map((name) => {
    const reason = layerReason(name, ctx);
    on[name] = !reason && flags[name] === true;
    return { name, label: LAYER_NAMES[name], on: on[name], disabled: !!reason, reason };
  });
  return { title: S.layers.title, items, legends: legendsVm(on, ctx) };
}

// --- Touren ---------------------------------------------------------------------------------------

/** A complete filter from whatever the state carries. `q` stays as typed. */
export function normalizeFilter(filter) {
  const f = obj(filter);
  const number = (v) => {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    return isNum(n) && n >= 0 ? n : null;
  };
  return {
    q: text(f.q),
    region: text(f.region),
    kind: KINDS.includes(f.kind) ? f.kind : '',
    difficulty: [...DIFFICULTIES, 'none'].includes(f.difficulty) ? f.difficulty : '',
    ascentMin: number(f.ascentMin),
    ascentMax: number(f.ascentMax),
  };
}

/** Lower case without accents, ß as ss: "Roßkopf" and "rosskopf" meet. */
const fold = (value) => text(value).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ß', 'ss');

let collator = null;
const byName = (a, b) => (collator ??= new Intl.Collator('de')).compare(text(a.name), text(b.name));

function matches(tour, filter, needle) {
  if (needle && ![tour.name, tour.osmName, tour.summit?.name].some((v) => fold(v).includes(needle))) return false;
  if (filter.region && tour.regionId !== filter.region) return false;
  if (filter.kind && tour.kind !== filter.kind) return false;
  if (filter.difficulty === 'none' ? tour.difficulty != null : filter.difficulty && tour.difficulty !== filter.difficulty) return false;
  if (filter.ascentMin !== null && !(tour.ascent_m >= filter.ascentMin)) return false;
  if (filter.ascentMax !== null && !(tour.ascent_m <= filter.ascentMax)) return false;
  return true;
}

function tourRow(tour, selectedId) {
  const T = S.tours;
  const kindLabel = KIND_NAMES[tour.kind] ?? DASH;
  const difficultyLabel = DIFFICULTY_NAMES[tour.difficulty] ?? T.difficultyUnknown;
  const ascent = fmtAscent(tour.ascent_m);
  const length = fmtLength(tour.length_m);
  const top = fmtEle(tour.summit?.ele_m ?? tour.maxEle_m);
  const topName = text(tour.summit?.name) || null;
  return {
    id: tour.id,
    name: text(tour.name),
    selected: tour.id === selectedId,
    ascent, length, top, topName,
    kind: KINDS.includes(tour.kind) ? tour.kind : null,
    kindLabel,
    difficulty: DIFFICULTIES.includes(tour.difficulty) ? tour.difficulty : null,
    difficultyLabel,
    label: T.rowLabel(text(tour.name), [kindLabel, ascent, length, `${topName ?? T.highest} ${top}`, `${T.filterDifficulty} ${difficultyLabel}`].join(', ')),
  };
}

function toursVm(ctx) {
  const T = S.tours;
  const all = ctx.tours;
  const filter = normalizeFilter(ctx.state.filter);
  const needle = fold(filter.q).trim();
  const shown = all.filter((tour) => matches(tour, filter, needle));

  const groups = [];
  const known = new Set(ctx.regions.map((r) => r.id));
  const groupOf = (regionId, name, bands) => {
    const tours = shown.filter((tour) => (regionId === null ? !known.has(tour.regionId) : tour.regionId === regionId)).sort(byName);
    if (tours.length) {
      groups.push({ regionId: regionId ?? 'none', name, countText: T.groupCount(tours.length), marks: marksOf(bands), tours: tours.map((tour) => tourRow(tour, ctx.state.tourId)) });
    }
  };
  for (const region of ctx.regions) {
    groupOf(region.id, region.name, ctx.hasBulletin ? ctx.set.regions[region.id]?.bands?.[ctx.period] : null);
  }
  groupOf(null, T.noRegion, null);

  const withTours = new Set(all.map((tour) => tour.regionId));
  const ascents = all.map((tour) => tour.ascent_m).filter(isNum);
  return {
    title: T.title,
    filter,
    activeFilters: [filter.q.trim() !== '', filter.region !== '', filter.kind !== '', filter.difficulty !== '', filter.ascentMin !== null || filter.ascentMax !== null].filter(Boolean).length,
    options: {
      regions: [{ value: '', label: T.allRegions }, ...ctx.regions.filter((r) => withTours.has(r.id)).map((r) => ({ value: r.id, label: r.name }))],
      kinds: [{ value: '', label: T.allKinds }, ...KINDS.filter((kind) => all.some((tour) => tour.kind === kind)).map((kind) => ({ value: kind, label: KIND_NAMES[kind] }))],
      difficulties: [{ value: '', label: T.allDifficulties }, ...DIFFICULTIES.map((d) => ({ value: d, label: DIFFICULTY_NAMES[d] })), { value: 'none', label: T.difficultyUnknown }],
      ascent: ascents.length
        ? { min: Math.floor(Math.min(...ascents) / 50) * 50, max: Math.ceil(Math.max(...ascents) / 50) * 50, step: 50 }
        : { min: 0, max: 0, step: 50 },
    },
    countText: T.count(shown.length, all.length),
    emptyText: all.length === 0 ? T.noneLoaded : shown.length === 0 ? T.empty : null,
    resetLabel: T.reset,
    groups,
  };
}

// --- Tourenkarte: profile -------------------------------------------------------------------------

/** A step that gives at most `maxTicks` ticks over `span`. */
function niceStep(span, steps, maxTicks) {
  for (const step of steps) if (span / step <= maxTicks) return step;
  return steps.at(-1);
}

const profileCache = new WeakMap(); // tour -> { set, period, hasBulletin, value }

function profileVm(tour, ctx) {
  const cached = profileCache.get(tour);
  if (cached && cached.set === ctx.set && cached.period === ctx.period && cached.hasBulletin === ctx.hasBulletin && cached.hasSplit === ctx.hasSplit) {
    return cached.value;
  }
  const value = buildProfile(tour, ctx);
  profileCache.set(tour, { set: ctx.set, period: ctx.period, hasBulletin: ctx.hasBulletin, hasSplit: ctx.hasSplit, value });
  return value;
}

function buildProfile(tour, ctx) {
  const P = S.card.profile;
  const { width, height, plot, steep: strip, axisY } = PROFILE_BOX;
  const profile = obj(tour.profile);
  const ele = list(profile.ele);
  const n = ele.length;
  const base = {
    title: P.title, width, height, plot, strip, axisY,
    label: P.label(text(tour.name), fmtEle(tour.start?.ele_m), fmtEle(tour.summit?.ele_m ?? tour.maxEle_m)),
    line: '', area: '', bands: [], lines: [], steep: [], steepLabel: P.steep,
    steepLegend: slopeLegend(), yTicks: [], xTicks: [], summit: null,
    bandsText: !ctx.hasBulletin ? P.bandsNone : ctx.hasSplit ? P.bands(S.bulletin.period[ctx.period]) : P.bandsAllDay,
  };
  const heights = ele.filter(isNum);
  if (n < 2 || heights.length < 2) return base;

  // Vertical scale: whole hundreds around the route, at least 400 m tall.
  const summitEle = isNum(tour.summit?.ele_m) ? tour.summit.ele_m : -Infinity;
  let lo = Math.floor((Math.min(...heights) - 20) / 100) * 100;
  let hi = Math.ceil((Math.max(...heights, summitEle) + 20) / 100) * 100;
  if (hi - lo < 400) hi = lo + 400;
  const xAt = (i) => plot.x0 + (Math.min(Math.max(i, 0), n - 1) / (n - 1)) * (plot.x1 - plot.x0);
  const yAt = (m) => plot.y1 - ((Math.min(Math.max(m, lo), hi) - lo) / (hi - lo)) * (plot.y1 - plot.y0);

  // The line, thinned out for long routes; a missing height breaks it.
  const stride = Math.max(1, Math.ceil(n / PROFILE_MAX_POINTS));
  const summitIndex = Number.isInteger(tour.summit?.index) ? Math.min(Math.max(tour.summit.index, 0), n - 1) : heights.indexOf(Math.max(...heights));
  let line = '';
  let pen = false;
  let first = null;
  let last = null;
  for (let i = 0; i < n; i++) {
    if (i % stride !== 0 && i !== n - 1 && i !== summitIndex) continue;
    if (!isNum(ele[i])) {
      pen = false;
      continue;
    }
    const x = round1(xAt(i));
    const y = round1(yAt(ele[i]));
    line += `${pen ? 'L' : 'M'}${x} ${y}`;
    pen = true;
    first ??= x;
    last = x;
  }
  base.line = line;
  base.area = `${line}L${last} ${plot.y1}L${first} ${plot.y1}Z`;

  const yStep = niceStep(hi - lo, [100, 200, 250, 500, 1000], 4);
  for (let m = Math.ceil(lo / yStep) * yStep; m <= hi; m += yStep) base.yTicks.push({ y: round1(yAt(m)), label: fmtInt(m) });

  const step_m = isNum(profile.step_m) && profile.step_m > 0 ? profile.step_m : 25;
  const total_km = ((n - 1) * step_m) / 1000;
  const xStep = niceStep(total_km, [0.5, 1, 2, 5, 10, 20, 50], 4);
  base.xTicks.push({ x: plot.x0, label: '0' });
  for (let km = xStep; km < total_km * 0.86; km += xStep) {
    base.xTicks.push({ x: round1(plot.x0 + (km / total_km) * (plot.x1 - plot.x0)), label: fmtNumber(km, xStep < 1 ? 1 : 0) });
  }
  base.xTicks.push({ x: plot.x1, label: fmtLength(isNum(tour.length_m) ? tour.length_m : total_km * 1000) });

  if (isNum(ele[summitIndex])) {
    base.summit = {
      x: round1(xAt(summitIndex)),
      y: round1(yAt(ele[summitIndex])),
      label: `${text(tour.summit?.name) || P.top} ${fmtEle(tour.summit?.ele_m ?? ele[summitIndex])}`,
    };
  }

  // Runs of equal values along the route, as x intervals that tile the plot.
  const runs = (values, keyOf) => {
    const out = [];
    let start = 0;
    for (let i = 1; i <= n; i++) {
      if (i < n && keyOf(values[i]) === keyOf(values[start])) continue;
      out.push({ key: keyOf(values[start]), x0: xAt(start - 0.5), x1: xAt(i - 0.5) });
      start = i;
    }
    return out;
  };

  // Danger bands of the selected period behind the line, per region the route crosses.
  if (ctx.hasBulletin) {
    const labelled = new Set();
    for (const run of runs(list(profile.region), (index) => (Number.isInteger(index) ? index : 0))) {
      const region = ctx.regionByIndex.get(run.key);
      const bands = list(ctx.set.regions[region?.id]?.bands?.[ctx.period]);
      bands.forEach((band, k) => {
        const lower = lowerOf(band.lower_m) ?? -Infinity;
        const upper = upperOf(band.upper_m) ?? Infinity;
        if (upper <= lo || lower >= hi) return;
        const rating = validRating(band.rating);
        const yTop = yAt(Math.min(upper, hi));
        const yBottom = yAt(Math.max(lower, lo));
        if (rating) {
          base.bands.push({ x: round1(run.x0), y: round1(yTop), w: round1(run.x1 - run.x0), h: round1(yBottom - yTop), rating, color: DANGER_COLORS[rating] });
        }
        if (k + 1 < bands.length && upper < hi) {
          const label = band.upperTreeline ? `${P.treeline} ${fmtEle(upper)}` : fmtEle(upper);
          base.lines.push({ x0: round1(run.x0), x1: round1(run.x1), y: round1(yTop), treeline: !!band.upperTreeline, label: labelled.has(label) ? null : label });
          labelled.add(label);
        }
      });
    }
  }

  // Terrain of 30 degrees or more within 100 m, in the colours of the steepness classes.
  const classOf = (deg) => {
    let cls = -1;
    for (let k = 0; k < SLOPE_CLASSES_DEG.length; k++) if (deg >= SLOPE_CLASSES_DEG[k]) cls = k;
    return cls;
  };
  for (const run of runs(list(profile.corridorSlope), (deg) => (isNum(deg) ? classOf(deg) : -1))) {
    if (run.key >= 0) base.steep.push({ x: round1(run.x0), w: round1(run.x1 - run.x0), color: SLOPE_COLORS[run.key] });
  }
  return base;
}

// --- Tourenkarte: sections ------------------------------------------------------------------------

const normalised = (shares) => {
  const values = list(shares).map((v) => (isNum(v) && v > 0 ? v : 0));
  const max = Math.max(0, ...values);
  return Array.from({ length: 8 }, (_, i) => (max > 0 ? round1(((values[i] ?? 0) / max) * 100) / 100 : 0));
};

function terrainVm(terrain) {
  const T = S.card.terrain;
  const t = obj(terrain);
  const shares = list(t.aspectShare);
  const top = shares
    .map((share, i) => ({ share, name: SECTOR_NAMES[i] }))
    .filter((s) => isNum(s.share) && s.share >= 0.1)
    .sort((a, b) => b.share - a.share)
    .slice(0, 3)
    .map((s) => `${s.name} ${fmtPercent(s.share)}`)
    .join(', ');
  return {
    title: T.title,
    corridorTitle: T.corridorTitle,
    rows: [30, 35, 40].map((deg) => ({ label: T.corridor(fmtDeg(deg)), value: fmtPercent(obj(t.corridorShare)[deg]), share: obj(t.corridorShare)[deg] ?? 0 })),
    maxOwn: { label: T.maxOwn, value: fmtDeg(t.maxSlopeDeg) },
    rose: { title: T.rose, shares: normalised(shares), text: top || DASH },
  };
}

function cardProblem(problem, index, routeShares) {
  const A = S.card.avalanche;
  const flags = aspectFlags(problem.aspects);
  const aspects = aspectsText(problem.aspects);
  const hazard = isHazard(problem.type);
  const reached = isNum(problem.shareInElevation) && problem.shareInElevation > 0;
  return {
    key: `${text(problem.type)}-${index}`,
    name: problemName(problem.type),
    hazard,
    aspectsText: aspects,
    range: rangeText(problem.lower_m, problem.upper_m, problem.lowerTreeline, problem.upperTreeline),
    rose: { problem: flags, route: routeShares },
    roseLabel: A.roseLabel(aspects),
    sharesHeading: A.sharesHeading,
    shares: hazard && reached
      ? [
        { id: 'elevation', label: A.inElevation, value: fmtPercent(problem.shareInElevation), share: problem.shareInElevation },
        { id: 'aspect', label: A.inAspect, value: fmtPercent(problem.shareInAspect), share: problem.shareInAspect ?? 0 },
        { id: 'steep', label: A.steep, value: fmtPercent(problem.shareSteep), share: problem.shareSteep ?? 0 },
      ]
      : null,
    notReachedText: hazard && !reached ? A.notReached : null,
    steepestText: hazard && reached && isNum(problem.steepestAffectedDeg) ? A.steepest(fmtDeg(problem.steepestAffectedDeg)) : null,
  };
}

function cardRegions(facts, routeShares, ctx) {
  const A = S.card.avalanche;
  return list(facts?.regions).map((region) => {
    const bands = [...list(region.bands)].reverse();
    const onRoute = Math.max(0, ...bands.map((b) => validRating(b.rating)));
    return {
      id: region.regionId,
      name: ctx.regionById.get(region.regionId)?.name ?? text(region.regionId),
      shareText: region.share >= 0.995 ? A.wholeRoute : A.regionShare(fmtPercent(region.share)),
      hasBulletin: !!region.hasBulletin,
      noBulletinText: region.hasBulletin ? null : A.regionNoBulletin,
      bands: bands.map((band) => ({
        ...mark(band.rating),
        level: levelText(band.rating),
        range: rangeText(band.from_m, band.to_m, band.fromTreeline, band.toTreeline),
        shareText: A.bandShare(fmtPercent(band.share)),
        share: isNum(band.share) ? band.share : 0,
      })),
      maxText: validRating(region.max) > onRoute ? A.regionMax(String(region.max)) : null,
      problems: list(region.problems).map((p, i) => cardProblem(p, i, routeShares)),
      noProblemsText: region.hasBulletin && list(region.problems).length === 0 ? A.noProblems : null,
    };
  });
}

function avalancheVm(card, tour, ctx) {
  const A = S.card.avalanche;
  const b = obj(card.bulletin);
  const status = ['current', 'expired', 'archive'].includes(b.status) ? b.status : 'none';
  let statusText;
  if (status === 'current') statusText = A.status.current(fmtDateTime(b.validTo, ctx.now));
  else if (status === 'expired') statusText = A.status.expired(fmtDateTime(b.validTo, ctx.now));
  else if (status === 'archive') statusText = A.status.archive(fmtDay(b.day, { year: true }));
  else statusText = A.status.none;

  const routeShares = normalised(card.terrain?.aspectShare);
  let periods = [];
  if (status !== 'none' && b.am && b.pm) {
    if (JSON.stringify(b.am) === JSON.stringify(b.pm)) {
      periods = [{ id: 'all', title: b.hasDaytimeSplit ? A.allDay : null, regions: cardRegions(b.am, routeShares, ctx) }];
    } else {
      periods = ['am', 'pm'].map((id) => ({ id, title: S.bulletin.period[id], regions: cardRegions(b[id], routeShares, ctx) }));
    }
  }

  const regionOf = list(tour.profile?.region);
  const outside = regionOf.length ? regionOf.filter((index) => !ctx.regionByIndex.has(index)).length / regionOf.length : 0;
  return {
    title: A.title,
    status,
    tone: { current: 'ok', expired: 'warn', archive: 'warn', none: 'off' }[status],
    badge: S.bulletin.badge[status],
    statusText,
    note: status === 'none' ? A.noneNote : null,
    periods,
    outsideText: outside > 0.005 ? A.outside(fmtPercent(outside)) : null,
    treelineText: status !== 'none' && isNum(b.treelineAssumed_m) ? A.treeline(fmtEle(b.treelineAssumed_m)) : null,
    roseLegend: periods.some((p) => p.regions.some((r) => r.problems.length)) ? A.roseLegend : null,
  };
}

function snowVm(snow, ctx) {
  const N = S.card.snow;
  const s = obj(snow);
  const points = [['start', N.atStart, s.start], ['top', N.atTop, s.summit]]
    .filter(([, , point]) => point && isNum(point.hs_cm))
    .map(([id, label, point]) => ({
      id, label,
      ele: fmtEle(point.ele_m),
      value: N.about(fmtCm(point.hs_cm)),
      note: point.extrapolated ? N.extrapolated : null,
    }));
  const count = fmtInt(s.stationsInFit ?? 0);
  const stations = list(s.stations).map((st) => ({
    id: String(st.id),
    name: text(st.name) || DASH,
    hs: fmtCm(st.hs_cm),
    d24: fmtDeltaCm(st.hs24_cm),
    ele: fmtEle(st.ele_m),
    dist: fmtKm(st.dist_km),
    age: st.time ? fmtAgeSince(st.time, ctx.now) : fmtAge(st.age_h),
    label: N.stationOpen(text(st.name)),
  }));
  return {
    title: N.title,
    estimateTitle: N.estimate,
    points,
    errorText: points.length ? (isNum(s.mae_cm) ? N.error(plusMinus(s.mae_cm), count) : N.errorUnknown(count)) : null,
    noModelText: points.length ? null : N.noModel,
    stationsTitle: N.stations,
    cols: N.cols,
    stations,
    noStationsText: stations.length ? null : N.noStations,
  };
}

function weatherVm(weather, ctx) {
  const W = S.card.weather;
  const base = { title: W.title, sourceText: W.source, snowText: W.snowNote, noneText: null, now: null, windows: null, days: null };
  if (!weather || (!weather.current && !weather.next48?.hours && !list(weather.days).length)) {
    return { ...base, noneText: W.none };
  }

  const cur = weather.current;
  if (cur && typeof cur === 'object') {
    const clock = fmtClock(cur.time);
    const facts = [
      { label: W.rows.temp, value: fmtTemp(cur.temp_c, 0) },
      { label: W.rows.freezing, value: fmtEle(cur.freezingLevel_m) },
      { label: W.rows.wind700, value: fmtWind(cur.wind700_kmh, cur.windDir700_deg) },
      { label: W.rows.wind850, value: fmtWind(cur.wind850_kmh, cur.windDir850_deg) },
      { label: W.rows.gusts, value: fmtSpeed(cur.gust10_kmh) },
      { label: W.rows.cloud, value: fmtPercent(isNum(cur.cloud_pct) ? cur.cloud_pct / 100 : null) },
      { label: W.rows.visibility, value: fmtVisibility(cur.visibility_m) },
    ];
    if (isNum(cur.precip_mm) && cur.precip_mm > 0 && isNum(cur.snowfallHeight_m)) {
      facts.splice(2, 0, { label: W.rows.snowLine, value: fmtEle(cur.snowfallHeight_m) });
    }
    base.now = { title: clock === DASH ? W.cols.now : `${W.cols.now}, ${clock}`, facts };
  }

  const wrap = (value, fn) => (value === DASH ? DASH : fn(value));
  const pct = (v) => fmtPercent(isNum(v) ? v / 100 : null);
  const span = (w) => {
    const s = obj(w);
    return {
      newSnow: newSnowText(s.snowfall_cm),
      temp: fmtTempRange(s.tempMin_c, s.tempMax_c),
      freezing: fmtEleRange(s.freezingLevelMin_m, s.freezingLevelMax_m),
      snowLine: fmtEleRange(s.snowfallHeightMin_m, s.snowfallHeightMax_m),
      wind700: wrap(fmtWind(s.wind700Max_kmh, s.wind700MaxDir_deg), W.windMax),
      gusts: wrap(fmtSpeed(s.gustMax_kmh), W.gustMax),
      cloud: wrap(pct(s.cloudMean_pct), W.mean),
      visibility: wrap(fmtVisibility(s.visibilityMin_m), W.visibilityMin),
    };
  };
  const rowsOf = (ids, cells) => ids
    .map((id) => ({ id, label: W.rows[id], cells: cells.map((cell) => cell[id]) }))
    .filter((row) => row.id !== 'snowLine' || row.cells.some((cell) => cell !== DASH));

  const fields = {
    newSnow: 'snowfall_cm', freezing: 'freezingLevel_m', snowLine: 'snowfallHeight_m', wind700: 'wind700_kmh',
    gusts: 'gust10_kmh', cloud: 'cloud_pct', visibility: 'visibility_m',
  };
  const windows = [24, 48].map((total) => {
    const window = weather[`next${total}`];
    const hours = window?.hours ?? 0;
    const title = hours < total ? W.coveredHours(hours, total) : W.cols[`next${total}`];
    const cells = span(hours ? window : null);
    for (const [id, field] of Object.entries(fields)) {
      const covered = window?.partialHours?.[field];
      if (covered === 0) cells[id] = DASH;
      else if (isNum(covered) && cells[id] !== DASH) cells[id] = W.partialValue(cells[id], W.coveredHours(covered, total));
    }
    return { title, cells };
  });
  base.windows = {
    cols: windows.map((window) => window.title),
    rows: rowsOf(Object.keys(fields), windows.map((window) => window.cells)),
  };

  const today = berlinDay(ctx.now);
  const days = list(weather.days).filter((day) => day && typeof day.date === 'string');
  const dayIndex = (date) => (today ? Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400e3) : 0);
  base.days = {
    title: W.daysHeading,
    cols: days.map((day) => ({ title: fmtDay(day.date), tag: day.date === today ? W.today : dayIndex(day.date) >= 2 ? W.dayCoarse : null })),
    rows: days.length ? rowsOf(['newSnow', 'temp', 'freezing', 'snowLine', 'wind700', 'cloud'], days.map(span)) : [],
  };
  return base;
}

const httpUrl = (value) => (typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null);

function cardVm(ctx) {
  const C = S.card;
  const tour = ctx.tours.find((t) => t.id === ctx.state.tourId);
  if (!tour) return null;
  const card = ctx.data.card && ctx.data.card.tourId === tour.id ? ctx.data.card : null;

  const regionNames = Object.entries(obj(tour.regions))
    .filter(([, share]) => share >= 0.05)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => ctx.regionById.get(id)?.name)
    .filter(Boolean);
  const summitName = text(tour.summit?.name);
  const summitEle = fmtEle(tour.summit?.ele_m ?? tour.maxEle_m);
  const facts = [
    { id: 'ascent', label: C.facts.ascent, value: fmtAscent(tour.ascent_m) },
    ...(isNum(tour.descent_m) && tour.descent_m >= 50 ? [{ id: 'descent', label: C.facts.descent, value: fmtAscent(tour.descent_m) }] : []),
    { id: 'length', label: C.facts.length, value: fmtLength(tour.length_m) },
    { id: 'start', label: C.facts.start, value: fmtEle(tour.start?.ele_m) },
    { id: 'summit', label: summitName ? C.facts.summit : C.facts.highest, value: summitName ? `${summitName}, ${summitEle}` : summitEle },
    { id: 'kind', label: C.facts.kind, value: KIND_NAMES[tour.kind] ?? DASH },
    { id: 'difficulty', label: C.facts.difficulty, value: DIFFICULTY_NAMES[tour.difficulty] ?? S.tours.difficultyUnknown },
  ];

  const bergfex = httpUrl(tour.bergfex_url);
  const osm = httpUrl(tour.osm_url);
  const links = [
    { id: 'bergfex', label: bergfex ? C.links.bergfexTour : C.links.bergfexList, href: bergfex ?? LINKS.bergfexList },
    { id: 'bulletin', label: C.links.bulletin, href: LINKS.bulletin },
    { id: 'dav', label: C.links.dav, href: LINKS.dav },
    ...(osm ? [{ id: 'osm', label: C.links.osm, href: osm }] : []),
  ];

  return {
    id: tour.id,
    title: C.title,
    name: text(tour.name),
    regionText: regionNames.join(', '),
    description: text(tour.description) || null,
    pending: !card,
    fly: { label: ctx.state.flying ? C.flying : C.fly, busy: !!ctx.state.flying },
    overviewLabel: C.overview,
    closeLabel: C.close,
    facts,
    profile: profileVm(tour, ctx),
    terrain: card ? terrainVm(card.terrain) : null,
    avalanche: card ? avalancheVm(card, tour, ctx) : null,
    snow: card ? snowVm(card.snow, ctx) : null,
    weather: card ? weatherVm(card.weather, ctx) : null,
    linksTitle: C.links.title,
    newTabText: C.links.newTab,
    links,
  };
}

// --- station, readout, footer ---------------------------------------------------------------------

function stationVm(ctx) {
  const id = ctx.state.stationId;
  if (id === null || id === undefined || id === '') return null;
  const T = S.station;
  const st = ctx.stations.find((s) => String(s.id) === String(id));
  if (!st) return { id: String(id), title: T.title, closeLabel: T.close, missing: true, name: T.title, note: T.gone, rows: [], changes: [], changesLabel: T.change, readingText: null };
  const region = ctx.regionById.get(st.regionId);
  const age = st.time ? fmtAgeSince(st.time, ctx.now) : fmtAge(st.age_h);
  const clock = fmtDateTime(st.time, ctx.now);
  return {
    id: String(st.id),
    title: T.title,
    closeLabel: T.close,
    missing: false,
    name: text(st.name) || T.title,
    note: null,
    hs: { label: T.hs, value: fmtCm(st.hs_cm) },
    rows: [
      { id: 'operator', label: T.operator, value: text(st.operator) || DASH },
      { id: 'ele', label: T.elevation, value: fmtEle(st.ele_m) },
      { id: 'region', label: T.region, value: region?.name ?? T.outside },
      { id: 'hs', label: T.hs, value: fmtCm(st.hs_cm) },
      { id: 'temp', label: T.temp, value: fmtTemp(st.ta_c) },
      { id: 'wind', label: T.wind, value: fmtWind(st.wind_kmh, st.windDir_deg) },
      { id: 'gust', label: T.gust, value: fmtSpeed(st.gust_kmh) },
      { id: 'humidity', label: T.humidity, value: fmtPercent(isNum(st.rh_pct) ? st.rh_pct / 100 : null) },
    ],
    changesLabel: T.change,
    changes: [['d24', st.hs24_cm], ['d48', st.hs48_cm], ['d72', st.hs72_cm]].map(([key, value]) => ({ id: key, label: T[key], value: fmtDeltaCm(value) })),
    readingText: age === DASH || clock === DASH ? T.readingUnknown : T.reading(age, clock),
  };
}

function readoutVm(ctx) {
  const hover = ctx.state.hover;
  if (!hover || typeof hover !== 'object' || !isNum(hover.ele_m)) return null;
  const R = S.readout;
  const items = [{ id: 'ele', label: R.ele, value: fmtEle(hover.ele_m) }];

  const slope = fmtDeg(hover.slopeDeg);
  const steeper = isNum(hover.steepDeg) && isNum(hover.slopeDeg) && Math.round(hover.steepDeg) > Math.round(hover.slopeDeg);
  items.push({ id: 'slope', label: R.slope, value: steeper ? R.slopeUpTo(slope, fmtDeg(hover.steepDeg)) : slope });
  items.push({ id: 'aspect', label: R.aspect, value: isNum(hover.slopeDeg) && hover.slopeDeg < 2 ? R.flat : aspectName(hover.aspectDeg) });

  const region = ctx.regionByIndex.get(hover.regionIndex) ?? null;
  items.push({ id: 'region', label: R.region, value: region ? region.name : hover.inBavaria ? R.outsideRegions : R.outsideBavaria });

  const rb = region && ctx.hasBulletin ? ctx.set.regions[region.id] : null;
  if (rb) {
    const am = ratingAt(rb, 'am', hover.ele_m);
    const pm = ratingAt(rb, 'pm', hover.ele_m);
    items.push(am === pm
      ? { id: 'danger', label: R.danger, value: ratingLabel(am), marks: [mark(am)] }
      : { id: 'danger', label: R.danger, value: R.dangerBoth(ratingWord(am), ratingWord(pm)), marks: [mark(am), mark(pm)] });
  }
  if (ctx.data.snowModel && isNum(hover.x) && isNum(hover.z)) {
    const { hs_cm, extrapolated } = snowAt(ctx.data.snowModel, hover.x, hover.z, hover.ele_m);
    const depth = fmtCm(hs_cm);
    items.push({ id: 'snow', label: R.snow, value: extrapolated ? R.snowExtrapolated(depth) : R.snowAbout(depth) });
  }
  return { title: R.title, items };
}

function footerVm(ctx) {
  const attribution = obj(ctx.data.attribution);
  return {
    note: S.footer.note,
    sourcesTitle: S.footer.sourcesTitle,
    sources: [attribution.terrain, attribution.regions, ...S.footer.sources].filter((line) => typeof line === 'string' && line !== ''),
  };
}

// --- entry ----------------------------------------------------------------------------------------

/**
 * @param {object} state see CONTRACT.md ("Condition card and Stream D"): now, layers, period, regionId, tourId,
 *   stationId, filter, sources, hover, flying. `hover` may carry `x` and `z` (model metres); with them the
 *   readout adds the estimated snow depth. Missing fields fall back to an empty default.
 * @param {object} data regions, tours, bulletin, stations, snowModel, snowSkill, weatherByRegion, card, attribution
 * @returns {{header:object, bulletin:object, layers:object, tours:object, card:object|null, station:object|null,
 *   readout:object|null, footer:object}}
 */
export function buildViewModel(state, data) {
  const st = obj(state);
  const d = obj(data);
  const now = toDate(st.now);
  const sources = obj(st.sources);
  const set = d.bulletin && typeof d.bulletin === 'object' && d.bulletin.regions && typeof d.bulletin.regions === 'object' ? d.bulletin : null;
  const status = bulletinStatus(set, now, { archive: obj(sources.bulletin).archive === true });
  const regions = list(d.regions).filter((r) => r && typeof r.id === 'string').sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const ctx = {
    state: st,
    data: d,
    now,
    sources,
    set,
    bulletinStatus: status,
    hasBulletin: status !== 'none',
    hasSplit: status !== 'none' && set.hasDaytimeSplit === true,
    period: st.period === 'pm' ? 'pm' : 'am',
    regions,
    regionById: new Map(regions.map((r) => [r.id, r])),
    regionByIndex: new Map(regions.map((r) => [r.index, r])),
    tours: list(d.tours).filter((t) => t && typeof t.id === 'string'),
    stations: list(d.stations).filter((s) => s && typeof s === 'object'),
  };
  return {
    header: headerVm(ctx),
    bulletin: bulletinVm(ctx),
    layers: layersVm(ctx),
    tours: toursVm(ctx),
    card: cardVm(ctx),
    station: stationVm(ctx),
    readout: readoutVm(ctx),
    footer: footerVm(ctx),
  };
}
