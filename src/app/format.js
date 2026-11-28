// German number, date and time formatting for the interface. Pure: no DOM.
// Dates are shown in Europe/Berlin with de-DE conventions. A missing or non-finite value prints DASH.

import { DASH, NBSP, UNITS, FORMAT, SECTOR_NAMES } from './strings.de.js';

export { DASH, NBSP };

const MINUS = '\u2212';
const SECTOR_CODES = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const unit = (text, u) => `${text}${NBSP}${u}`;

const numberFormats = new Map();
function numberFormat(digits) {
  let f = numberFormats.get(digits);
  if (!f) {
    f = new Intl.NumberFormat('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    numberFormats.set(digits, f);
  }
  return f;
}

/** Rounds half away from zero (−10.5 -> −11, like people do), never returns -0. */
function roundTo(value, digits = 0) {
  const f = 10 ** digits;
  return (Math.sign(value) * Math.round(Math.abs(value) * f)) / f + 0;
}

/** 12345.6 -> "12.345,6"; negative numbers get a real minus sign; never "-0". */
export function fmtNumber(value, digits = 0) {
  if (!isNum(value)) return DASH;
  const rounded = roundTo(value, digits);
  const text = numberFormat(digits).format(Math.abs(rounded));
  return rounded < 0 ? MINUS + text : text;
}

export const fmtInt = (value) => fmtNumber(value, 0);

/** 1884 -> "1.884 m" */
export const fmtEle = (m) => (isNum(m) ? unit(fmtInt(m), UNITS.m) : DASH);

/** "1.220 bis 1.290 m"; one value if both are the same or one is missing. */
export function fmtEleRange(min, max) {
  if (!isNum(min) && !isNum(max)) return DASH;
  if (!isNum(min) || !isNum(max) || roundTo(min) === roundTo(max)) return fmtEle(isNum(max) ? max : min);
  return unit(FORMAT.range(fmtInt(min), fmtInt(max)), UNITS.m);
}

/** 791 -> "791 Hm" */
export const fmtAscent = (m) => (isNum(m) ? unit(fmtInt(m), UNITS.hm) : DASH);

/** Route length in metres: "850 m", "6,6 km", "123 km". */
export function fmtLength(m) {
  if (!isNum(m)) return DASH;
  if (m < 1000) return unit(fmtInt(m), UNITS.m);
  return fmtKm(m / 1000, 100);
}

/** Distance in kilometres: one decimal below `wholeFrom` km, whole numbers from there. */
export function fmtKm(km, wholeFrom = 10) {
  if (!isNum(km)) return DASH;
  return unit(fmtNumber(km, km < wholeFrom ? 1 : 0), UNITS.km);
}

/** A share 0..1 as "15 %"; a share that is not zero never rounds down to "0 %" or up to "100 %". */
export function fmtPercent(share) {
  if (!isNum(share)) return DASH;
  const pct = Math.round(share * 100);
  if (share > 0 && pct === 0) return FORMAT.under(unit('1', UNITS.percent));
  if (share < 1 && pct === 100) return FORMAT.over(unit('99', UNITS.percent));
  return unit(fmtInt(pct), UNITS.percent);
}

/** Snow depth: "14 cm". */
export const fmtCm = (cm, digits = 0) => (isNum(cm) ? unit(fmtNumber(cm, digits), UNITS.cm) : DASH);

/** Change of the snow depth: "+3 cm", "−1 cm", "±0 cm". */
export function fmtDeltaCm(cm) {
  if (!isNum(cm)) return DASH;
  const rounded = roundTo(cm);
  const sign = rounded > 0 ? '+' : rounded < 0 ? MINUS : '±';
  return unit(sign + fmtInt(Math.abs(rounded)), UNITS.cm);
}

/** "−4,2 °C" */
export const fmtTemp = (c, digits = 1) => (isNum(c) ? unit(fmtNumber(c, digits), UNITS.degC) : DASH);

/** "−11 bis −6 °C", whole degrees. */
export function fmtTempRange(min, max) {
  if (!isNum(min) || !isNum(max)) return DASH;
  if (roundTo(min) === roundTo(max)) return fmtTemp(min, 0);
  return unit(FORMAT.range(fmtNumber(min, 0), fmtNumber(max, 0)), UNITS.degC);
}

/** "22 km/h" */
export const fmtSpeed = (kmh) => (isNum(kmh) ? unit(fmtInt(kmh), UNITS.kmh) : DASH);

/** "34°" */
export const fmtDeg = (deg) => (isNum(deg) ? `${fmtInt(deg)}${UNITS.deg}` : DASH);

/** Visibility in metres: "240 m", "2,4 km", "24 km". */
export function fmtVisibility(m) {
  if (!isNum(m)) return DASH;
  return m < 1000 ? unit(fmtInt(Math.round(m / 10) * 10), UNITS.m) : fmtKm(m / 1000);
}

/** Age in hours: "gerade eben", "vor 35 min", "vor 2 h", "vor 3 Tagen". */
export function fmtAge(hours) {
  if (!isNum(hours)) return DASH;
  const minutes = Math.round(hours * 60);
  if (minutes < 1) return FORMAT.justNow;
  if (minutes < 90) return FORMAT.ago(FORMAT.minutes(minutes));
  if (hours < 48) return FORMAT.ago(FORMAT.hours(Math.round(hours)));
  return FORMAT.ago(FORMAT.days(Math.round(hours / 24)));
}

/** Age of a time stamp at `now`. */
export function fmtAgeSince(time, now) {
  const t = toMs(time);
  const n = toMs(now);
  return Number.isFinite(t) && Number.isFinite(n) ? fmtAge((n - t) / 3.6e6) : DASH;
}

/** Sector index 0..7 of a direction in degrees clockwise from north, or -1. */
function sectorOf(deg) {
  if (!isNum(deg)) return -1;
  return Math.round((((deg % 360) + 360) % 360) / 45) % 8;
}

/** Aspect in degrees -> "N", "NO", "O", "SO", "S", "SW", "W", "NW". */
export function aspectName(deg) {
  const sector = sectorOf(deg);
  return sector < 0 ? DASH : SECTOR_NAMES[sector];
}

/** Sector index or code ("NE") -> German name ("NO"). */
export function sectorName(sector) {
  const index = typeof sector === 'string' ? SECTOR_CODES.indexOf(sector.trim().toUpperCase()) : sector;
  return Number.isInteger(index) && index >= 0 && index < 8 ? SECTOR_NAMES[index] : DASH;
}

/** ["N", "NE", "E"] -> "N, NO, O" */
export function aspectList(sectors) {
  if (!Array.isArray(sectors) || sectors.length === 0) return DASH;
  return sectors.map(sectorName).join(', ');
}

/** Direction the wind comes from, as a sector name. */
export const windDirName = aspectName;

/** "22 km/h aus O"; below 1 km/h "windstill". */
export function fmtWind(kmh, dirDeg) {
  if (!isNum(kmh)) return DASH;
  if (kmh < 1) return FORMAT.calm;
  return isNum(dirDeg) ? FORMAT.windFrom(fmtSpeed(kmh), windDirName(dirDeg)) : fmtSpeed(kmh);
}

// --- dates ----------------------------------------------------------------------------------------

/** Date, ISO string or epoch milliseconds -> epoch milliseconds (NaN if unusable). */
function toMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value !== '') return Date.parse(value);
  return NaN;
}

const BERLIN = 'Europe/Berlin';
let partsFormat = null;

/** Calendar and clock fields of an instant in Europe/Berlin. */
function berlinParts(ms) {
  partsFormat ??= new Intl.DateTimeFormat('de-DE', {
    timeZone: BERLIN, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23', weekday: 'short',
  });
  const parts = {};
  for (const { type, value } of partsFormat.formatToParts(ms)) parts[type] = value;
  parts.weekday = parts.weekday.replace(/\.$/, '');
  return parts;
}

/** Europe/Berlin calendar day "YYYY-MM-DD" of an instant, or null. */
export function berlinDay(value) {
  const ms = toMs(value);
  if (!Number.isFinite(ms)) return null;
  const p = berlinParts(ms);
  return `${p.year}-${p.month}-${p.day}`;
}

/** "20:53" */
export function fmtTime(value) {
  const ms = toMs(value);
  if (!Number.isFinite(ms)) return DASH;
  const p = berlinParts(ms);
  return `${p.hour}:${p.minute}`;
}

/** "20:53 Uhr" */
export function fmtClock(value) {
  const time = fmtTime(value);
  return time === DASH ? DASH : unit(time, UNITS.clock);
}

/** "28.11.2026" */
export function fmtDate(value) {
  const ms = toMs(value);
  if (!Number.isFinite(ms)) return DASH;
  const p = berlinParts(ms);
  return `${p.day}.${p.month}.${p.year}`;
}

let longFormat = null;
/** "Samstag, 28. November 2026" */
export function fmtDateLong(value) {
  const ms = toMs(value);
  if (!Number.isFinite(ms)) return DASH;
  longFormat ??= new Intl.DateTimeFormat('de-DE', {
    timeZone: BERLIN, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
  return longFormat.format(ms);
}

/** "Sa., 28.11."; with `year` "Sa., 28.11.2026". */
export function fmtWeekdayDate(value, { year = false } = {}) {
  const ms = toMs(value);
  if (!Number.isFinite(ms)) return DASH;
  const p = berlinParts(ms);
  return `${p.weekday}., ${p.day}.${p.month}.${year ? p.year : ''}`;
}

/**
 * Time of an instant relative to `now`: only the clock on the same Berlin day ("17:00 Uhr"),
 * otherwise with weekday and date ("So., 29.11., 17:00 Uhr"), with the year if it differs.
 */
export function fmtDateTime(value, now) {
  const ms = toMs(value);
  if (!Number.isFinite(ms)) return DASH;
  const nowMs = toMs(now);
  if (Number.isFinite(nowMs) && berlinDay(ms) === berlinDay(nowMs)) return fmtClock(ms);
  const otherYear = Number.isFinite(nowMs) && berlinParts(ms).year !== berlinParts(nowMs).year;
  return `${fmtWeekdayDate(ms, { year: otherYear })}, ${fmtClock(ms)}`;
}

/** A calendar day "YYYY-MM-DD" (already a Berlin date) -> "Mo., 30.11." */
export function fmtDay(day, opts) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return DASH;
  return fmtWeekdayDate(`${day}T12:00:00Z`, opts); // noon UTC is the same day in Berlin all year
}
