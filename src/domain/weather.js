// Mountain weather from Open-Meteo: request URL, tolerant normalisation, summaries. Pure: no three.js, no DOM.
//
// Measured on 2026-11-28 (test/fixtures/weather-2026-11-28*.json):
//   - `models=icon_d2` alone ends 48 h after its model run (43 to 47 h ahead of now), then every variable is
//     null. `models=icon_seamless` (ICON-D2, continued with ICON-EU) answers all 13 variables, including
//     `snowfall_height`, for every hour of four days, so one call per refresh is enough.
//   - Several points give an array in request order, a single point gives one object. The answer echoes the
//     grid cell's coordinates, not the requested ones, so points are matched by position.
//   - `snowfall` and `precipitation` are sums of the preceding hour; everything else is the value at the hour.
//     `snowfall` is 0.7 cm per mm of water in every snowy hour of the fixtures (a fixed density of about
//     140 kg/m3), so cold powder comes out lower than it falls.
//   - `timezone=UTC` starts the series at 00:00 UTC of the current UTC day. Four days always reach past
//     now + 48 h and past the end of the third Europe/Berlin calendar day.

/** Open-Meteo forecast endpoint (no key, CORS open). */
export const WEATHER_API = 'https://api.open-meteo.com/v1/forecast';
export const WEATHER_MODEL = 'icon_seamless';
export const WEATHER_DAYS = 4;

// Series field, Open-Meteo variable, kind of unit.
const VARIABLES = [
  ['temp_c', 'temperature_2m', 'temperature'],
  ['freezingLevel_m', 'freezing_level_height', 'height'],
  ['snowfallHeight_m', 'snowfall_height', 'height'],
  ['snowfall_cm', 'snowfall', 'snow'],
  ['precip_mm', 'precipitation', 'precipitation'],
  ['wind10_kmh', 'wind_speed_10m', 'speed'],
  ['gust10_kmh', 'wind_gusts_10m', 'speed'],
  ['wind850_kmh', 'wind_speed_850hPa', 'speed'],
  ['windDir850_deg', 'wind_direction_850hPa', 'angle'],
  ['wind700_kmh', 'wind_speed_700hPa', 'speed'],
  ['windDir700_deg', 'wind_direction_700hPa', 'angle'],
  ['cloud_pct', 'cloud_cover', 'percent'],
  ['visibility_m', 'visibility', 'height'],
];

/** Value fields of a Series, in request order (`time` comes first and is not listed). */
export const SERIES_FIELDS = Object.freeze(VARIABLES.map(([field]) => field));

const same = (v) => v;
const times = (factor) => (v) => v * factor;
// Unit strings exactly as Open-Meteo writes them in `hourly_units`, with the conversion to the Series unit.
// `digits` also tidies the fractional metres that the blend between ICON-D2 and ICON-EU produces.
const KINDS = {
  temperature: { digits: 1, units: { '°C': same, '°F': (v) => ((v - 32) * 5) / 9 } },
  height: { digits: 0, units: { m: same, ft: times(0.3048) } },
  snow: { digits: 2, units: { cm: same, inch: times(2.54) } },
  precipitation: { digits: 1, units: { mm: same, inch: times(25.4) } },
  speed: { digits: 1, units: { 'km/h': same, 'm/s': times(3.6), 'mp/h': times(1.609344), kn: times(1.852) } },
  angle: { digits: 0, units: { '°': same } },
  percent: { digits: 0, units: { '%': same } },
};

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function round(value, digits) {
  const f = 10 ** digits;
  return Math.round(value * f) / f + 0; // + 0 turns -0 into 0
}

/**
 * Request for hourly values at several points, each adjusted to its own altitude.
 * Every point counts as one call against Open-Meteo's limits; keep a request to about 50 points.
 * @param {{id:string, lat:number, lon:number, ele_m?:number|null}[]} points a point without `ele_m` uses the
 *   model's grid-cell height
 * @param {{model?:string, days?:number}} [opts]
 */
export function weatherUrl(points, { model = WEATHER_MODEL, days = WEATHER_DAYS } = {}) {
  if (!Array.isArray(points) || points.length === 0) throw new RangeError('weatherUrl: at least one point is required');
  const coordinate = (point, key) => {
    const value = point?.[key];
    if (!isNum(value)) throw new TypeError(`weatherUrl: point "${point?.id}" has no numeric ${key}`);
    return String(Number(value.toFixed(4)));
  };
  const list = (fn) => points.map(fn).join(',');
  return (
    `${WEATHER_API}?latitude=${list((p) => coordinate(p, 'lat'))}&longitude=${list((p) => coordinate(p, 'lon'))}` +
    `&elevation=${list((p) => (isNum(p.ele_m) ? String(Math.round(p.ele_m) + 0) : 'nan'))}` +
    `&hourly=${VARIABLES.map(([, name]) => name).join(',')}` +
    `&models=${model}&forecast_days=${days}&timeformat=unixtime&timezone=UTC`
  );
}

/** Unix seconds of one `hourly.time` entry: a number (`unixtime`) or an ISO string in the answer's local time. */
function toUnix(value, offset_s) {
  if (isNum(value)) return value;
  if (typeof value !== 'string') return null;
  const zoned = /(?:Z|[+-]\d\d:?\d\d)$/i.test(value);
  const ms = Date.parse(zoned ? value : `${value}Z`);
  if (!Number.isFinite(ms)) return null;
  return ms / 1000 - (zoned ? 0 : offset_s);
}

function toSeries(location) {
  const hourly = location?.hourly;
  const units = location?.hourly_units;
  const offset_s = isNum(location?.utc_offset_seconds) ? location.utc_offset_seconds : 0;
  const rows = [];
  const time = [];
  (Array.isArray(hourly?.time) ? hourly.time : []).forEach((value, i) => {
    const t = toUnix(value, offset_s);
    if (t === null) return; // a row without a readable time is dropped from every array
    rows.push(i);
    time.push(t);
  });
  const series = { time };
  for (const [field, name, kind] of VARIABLES) {
    const raw = hourly?.[name];
    const unit = units?.[name];
    const { digits, units: known } = KINDS[kind];
    // No unit given: the request never changes units, so the default is assumed. A unit that is given
    // but unknown leaves the variable empty rather than passing on numbers in the wrong unit.
    const convert = unit === undefined || unit === null ? same : Object.hasOwn(known, unit) ? known[unit] : null;
    const usable = convert !== null && Array.isArray(raw);
    series[field] = rows.map((i) => (usable && isNum(raw[i]) ? round(convert(raw[i]), digits) : null));
  }
  return series;
}

/**
 * Open-Meteo answer -> one Series per point, matched by position.
 * `Series = { time: number[] (unix seconds), temp_c, freezingLevel_m, snowfallHeight_m, snowfall_cm, precip_mm,
 * wind10_kmh, gust10_kmh, wind850_kmh, windDir850_deg, wind700_kmh, windDir700_deg, cloud_pct, visibility_m }`,
 * all arrays of the same length with `null` where the model has no value. `temp_c` is the 2 m temperature
 * adjusted to the point's altitude; `snowfall_cm` and `precip_mm` are sums of the hour before each time.
 * Never throws: a missing variable is an array of nulls, a missing or broken location an empty series.
 * @param {object|object[]|null} json raw answer (array for several points, object for one)
 * @param {{id:string}[]} points the points of the request, in request order
 * @returns {Record<string, object>}
 */
export function normalizeWeather(json, points) {
  const out = {};
  if (!Array.isArray(points)) return out;
  const list = Array.isArray(json) ? json : [json];
  points.forEach((point, i) => {
    if (point?.id === undefined || point?.id === null) return;
    out[point.id] = toSeries(list[i]);
  });
  return out;
}

// --- summaries ------------------------------------------------------------------------------------------------

let berlinFormat = null;

/** Europe/Berlin calendar date (YYYY-MM-DD) of a unix time. */
function berlinDate(unix_s) {
  berlinFormat ??= new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const part = {};
  for (const { type, value } of berlinFormat.formatToParts(unix_s * 1000)) part[type] = value;
  return `${part.year}-${part.month}-${part.day}`;
}

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

const isoOf = (unix_s) => new Date(unix_s * 1000).toISOString().replace('.000Z', 'Z');

/** Values of one field at the given rows, without the gaps. */
function valuesOf(series, field, rows) {
  const column = series[field];
  const out = [];
  if (!Array.isArray(column)) return out;
  for (const i of rows) if (isNum(column[i])) out.push(column[i]);
  return out;
}

const hasData = (series, i) => SERIES_FIELDS.some((field) => isNum(series[field]?.[i]));
const sumOf = (values, digits) => (values.length ? round(values.reduce((a, b) => a + b, 0), digits) : null);
const minOf = (values) => (values.length ? values.reduce((a, b) => Math.min(a, b)) : null);
const maxOf = (values) => (values.length ? values.reduce((a, b) => Math.max(a, b)) : null);
const meanOf = (values) => (values.length ? round(values.reduce((a, b) => a + b, 0) / values.length, 0) : null);

/** Strongest 700 hPa wind within the rows and the direction of that hour (first one on a tie). */
function strongestWind(series, rows) {
  let best = -1;
  for (const i of rows) {
    const speed = series.wind700_kmh?.[i];
    if (isNum(speed) && (best < 0 || speed > series.wind700_kmh[best])) best = i;
  }
  if (best < 0) return { wind700Max_kmh: null, wind700MaxDir_deg: null };
  const dir = series.windDir700_deg?.[best];
  return { wind700Max_kmh: series.wind700_kmh[best], wind700MaxDir_deg: isNum(dir) ? dir : null };
}

/** Lowest and highest snowfall height over the rows with precipitation; both null if there is no such row. */
function snowfallLine(series, rows) {
  const wet = rows.filter((i) => isNum(series.precip_mm?.[i]) && series.precip_mm[i] > 0);
  const heights = valuesOf(series, 'snowfallHeight_m', wet);
  return { snowfallHeightMin_m: minOf(heights), snowfallHeightMax_m: maxOf(heights) };
}

function windowSummary(series, rows) {
  const hours = rows.filter((i) => hasData(series, i)).length;
  const partialHours = {};
  const countCoverage = (field, count) => {
    if (count < hours) partialHours[field] = count;
  };
  for (const field of ['snowfall_cm', 'freezingLevel_m', 'wind700_kmh', 'gust10_kmh', 'cloud_pct', 'visibility_m']) {
    countCoverage(field, valuesOf(series, field, rows).length);
  }
  // A dry hour is known to have no snowfall line. A wet hour needs a height from the model.
  countCoverage('snowfallHeight_m', rows.filter((i) => (
    isNum(series.precip_mm?.[i]) && (series.precip_mm[i] === 0 || isNum(series.snowfallHeight_m?.[i]))
  )).length);
  const levels = valuesOf(series, 'freezingLevel_m', rows);
  return {
    hours,
    ...(Object.keys(partialHours).length ? { partialHours } : {}),
    snowfall_cm: sumOf(valuesOf(series, 'snowfall_cm', rows), 1),
    precip_mm: sumOf(valuesOf(series, 'precip_mm', rows), 1),
    freezingLevelMin_m: minOf(levels),
    freezingLevelMax_m: maxOf(levels),
    ...snowfallLine(series, rows),
    ...strongestWind(series, rows),
    gustMax_kmh: maxOf(valuesOf(series, 'gust10_kmh', rows)),
    cloudMean_pct: meanOf(valuesOf(series, 'cloud_pct', rows)),
    visibilityMin_m: minOf(valuesOf(series, 'visibility_m', rows)),
  };
}

function daySummary(series, date, rows, sumRows) {
  const temps = valuesOf(series, 'temp_c', rows);
  const levels = valuesOf(series, 'freezingLevel_m', rows);
  return {
    date,
    hours: rows.filter((i) => hasData(series, i)).length,
    snowfall_cm: sumOf(valuesOf(series, 'snowfall_cm', sumRows), 1),
    tempMin_c: minOf(temps),
    tempMax_c: maxOf(temps),
    freezingLevelMin_m: minOf(levels),
    freezingLevelMax_m: maxOf(levels),
    ...snowfallLine(series, sumRows), // the hours of the day's sums, since precipitation picks them
    ...strongestWind(series, rows),
    cloudMean_pct: meanOf(valuesOf(series, 'cloud_pct', rows)),
  };
}

/**
 * Key figures of one Series around `now`. No NaN anywhere: a figure without data is `null`.
 *
 * - `current`: the hour with data nearest to now (the earlier one on a tie), `{ time: ISO string, ...one value
 *   per Series field }`, or `null` if no such hour lies within one hour of now.
 * - `next24`, `next48`: the hours with `now < time <= now + 24 h / 48 h`:
 *   `{ hours, snowfall_cm, precip_mm, freezingLevelMin_m, freezingLevelMax_m, snowfallHeightMin_m,
 *   snowfallHeightMax_m, wind700Max_kmh, wind700MaxDir_deg, gustMax_kmh, cloudMean_pct, visibilityMin_m }`.
 *   `hours` counts the hours that had data (24 or 48 when complete); sums and means run over those hours only.
 *   `partialHours` records the coverage of displayed variables with fewer observations than `hours`.
 *   The snowfall line (`snowfallHeightMin_m`, `snowfallHeightMax_m`) spans only the hours with precipitation
 *   above 0 mm that have a snowfall height; without such an hour both are `null`.
 * - `days`: up to three Europe/Berlin calendar days starting today, each
 *   `{ date: 'YYYY-MM-DD', hours, snowfall_cm, tempMin_c, tempMax_c, freezingLevelMin_m, freezingLevelMax_m,
 *   snowfallHeightMin_m, snowfallHeightMax_m, wind700Max_kmh, wind700MaxDir_deg, cloudMean_pct }` over the
 *   whole day, hours before now included. A day without data is left out. `snowfall_cm` and the snowfall line
 *   take the hours stamped 01:00 to 24:00, because each sum covers the hour before its time.
 * @param {object} series one Series from normalizeWeather
 * @param {Date} now
 */
export function summarizeWeather(series, now) {
  const s = series && typeof series === 'object' ? series : {};
  const time = Array.isArray(s.time) ? s.time : [];
  const now_s = now instanceof Date ? now.getTime() / 1000 : NaN;
  if (!Number.isFinite(now_s)) {
    return { current: null, next24: windowSummary(s, []), next48: windowSummary(s, []), days: [] };
  }

  let nearest = -1;
  for (let i = 0; i < time.length; i++) {
    if (!isNum(time[i]) || !hasData(s, i)) continue;
    if (nearest < 0 || Math.abs(time[i] - now_s) < Math.abs(time[nearest] - now_s)) nearest = i;
  }
  let current = null;
  if (nearest >= 0 && Math.abs(time[nearest] - now_s) <= 3600) {
    current = { time: isoOf(time[nearest]) };
    for (const field of SERIES_FIELDS) current[field] = isNum(s[field]?.[nearest]) ? s[field][nearest] : null;
  }

  const ahead = (hours) => {
    const rows = [];
    for (let i = 0; i < time.length; i++) if (time[i] > now_s && time[i] <= now_s + hours * 3600) rows.push(i);
    return rows;
  };

  const dates = [0, 1, 2].map((n) => addDays(berlinDate(now_s), n));
  const rowsOf = new Map(dates.map((date) => [date, { at: [], before: [] }]));
  for (let i = 0; i < time.length; i++) {
    if (!isNum(time[i])) continue;
    rowsOf.get(berlinDate(time[i]))?.at.push(i);
    rowsOf.get(berlinDate(time[i] - 1))?.before.push(i);
  }
  const days = dates
    .map((date) => daySummary(s, date, rowsOf.get(date).at, rowsOf.get(date).before))
    .filter((day) => day.hours > 0);

  return { current, next24: windowSummary(s, ahead(24)), next48: windowSummary(s, ahead(48)), days };
}
