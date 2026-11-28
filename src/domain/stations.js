// Weather stations of the EAWS "linea" feed -> Station[] (see CONTRACT.md, stream C2).
// Pure: no three.js, no DOM.
//
// Feed: https://static.avalanche.report/eaws_weather_stations/linea.geojson (generator
// @albina-euregio/linea). One Point feature per station, coordinates [lon, lat, elevation];
// the elevation is missing for some stations outside the model box (then `properties.altitude`
// may carry it). A measurement that a station does not have is ABSENT from `properties`, never
// null. The feed's `microRegionID` still names retired Bavarian regions (DE-BY-10/-40/-50) and
// gives Tyrolean ids to stations that stand on Bavarian ground, so regions come from the polygons.
//
// Units, established on the feed of 2026-11-28 19:50 UTC (1956 stations, 276 in the model box):
//
// - Names and units are those of the SMET files the feed is built from (`properties.dataURLs`).
//   The header of https://lawinen.at/smet/bay/woche/BRWI1.smet.gz (Brauneck Windstation) reads
//   `fields = timestamp TA RH DW VW DW_MAX VW_MAX`, `units = ISO8601 K RH deg m/s deg m/s`.
// - HS: metres. All 770 values: median 0.23, 95 % below 0.69, maximum 3.92 (broken sensors
//   reach -7.77). LWD Bayern's own API (api-la-dok.bayern.de/public/weatherWeb/{id}, HS in cm,
//   TS in CET) at the same instant: Zugspitzplatt 46.3 cm / feed 0.46, Brauneck 27.2 / 0.27,
//   Kuehroint 12.8 / 0.13.
// - HSD_24 / HSD_48 / HSD_72: metres, HS(now) - HS(now - n hours); negative when the snowpack
//   settles or melts (range in the feed -1.31 .. 3.87, the extremes are sensor jumps). API
//   HS(now) - HS(48 h earlier) against the feed: Zugspitzplatt -11.6 cm / -0.12, Brauneck -2.9 /
//   -0.03, Kuehroint -2.9 / -0.03. The 24 h value agrees within 1 cm (computed on rounded depths).
// - TA: Kelvin. Range 258.8 .. 287.1. API air temperature in degC + 273.15 against the feed:
//   Zugspitzplatt 267.15 / 267.1, Brauneck 274.45 / 274.4, Kuehroint 268.75 / 268.8.
// - VW, VW_MAX: m/s (SMET header). They are NOT the latest 10-minute reading: VW is the mean wind
//   of the last 3 hours and VW_MAX the strongest gust of the last 3 hours. Brauneck Windstation:
//   the latest 10-minute mean was 5.1 m/s with a 5.5 m/s gust, the 3-hour mean of the API's `ff`
//   was 7.51 and the 3-hour maximum of `ffBoe` 11.37; the feed says VW 7.5, VW_MAX 11.4.
//   Funtenseetauern: 3-hour mean 5.48, feed 5.5. VW_MAX >= VW holds for all 762 stations with both.
// - DW: degrees, 0 .. 360, the direction the wind comes from, latest reading (API `dd` 179 / feed
//   179, 110 / 110). Calm stations report 0.
// - RH: fraction 0 .. 1 (range 0.01 .. 1.003).
// - date: ISO 8601 UTC with milliseconds; the time of the last row of the station's file. The
//   values are the latest valid readings, which can be one 10-minute step older. A few providers
//   deliver timestamps up to two hours ahead of the clock.
//
// The same sensor can appear twice under two operators (ten pairs in the fixture, eight of them
// inside the model box: at most 11 m apart, same elevation, same reading); `dedupeStations`
// removes the twin.

import { BBOX, toModel } from '../geo/mercator.js';
import { regionAt } from './regions.js';

export const STATIONS_URL = 'https://static.avalanche.report/eaws_weather_stations/linea.geojson';

const KELVIN = 273.15;
const MS_TO_KMH = 3.6;

// Plausibility bounds in feed units. Values outside become null.
/** Depth below zero down to this value (m) is sensor noise and counts as bare ground. */
const HS_NOISE_M = -0.05;
const HS_MAX_M = 15;
const HSD_MAX_M = 5;
const TA_MIN_K = 180;
const TA_MAX_K = 340;
const VW_MAX_MS = 100;
/** Sensors overshoot saturation a little (1.003 in the feed); beyond this it is not a fraction. */
const RH_MAX = 1.1;

const MEASUREMENTS = ['hs_cm', 'hs24_cm', 'hs48_cm', 'hs72_cm', 'ta_c', 'wind_kmh', 'gust_kmh', 'windDir_deg', 'rh_pct'];

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
/** Round to `digits` decimals; never returns -0. */
const round = (v, digits = 0) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f + 0;
};
const inRange = (v, min, max) => (finite(v) && v >= min && v <= max ? v : null);

function depth_cm(hs) {
  if (!finite(hs) || hs < HS_NOISE_M || hs > HS_MAX_M) return null;
  return round(Math.max(0, hs) * 100, 1);
}

function depthChange_cm(hsd) {
  const v = inRange(hsd, -HSD_MAX_M, HSD_MAX_M);
  return v === null ? null : round(v * 100, 1);
}

function speed_kmh(vw) {
  const v = inRange(vw, 0, VW_MAX_MS);
  return v === null ? null : round(v * MS_TO_KMH, 1);
}

/** Date, epoch milliseconds or ISO string -> epoch milliseconds (NaN if invalid). */
const timeMs = (now) => (now instanceof Date ? now.getTime() : new Date(now).getTime());

/** Hours between a station's reading and `now`, never negative; null without a valid time. */
export function stationAge_h(station, now) {
  const t = Date.parse(station?.time ?? '');
  const n = timeMs(now);
  if (!Number.isFinite(t) || !Number.isFinite(n)) return null;
  return Math.max(0, (n - t) / 3.6e6);
}

function normalizeFeature(feature, regions, now) {
  const c = feature?.geometry?.type === 'Point' ? feature.geometry.coordinates : null;
  if (!Array.isArray(c) || !finite(c[0]) || !finite(c[1])) return null;
  const [lon, lat] = c;
  const p = feature.properties ?? {};
  const name = typeof p.name === 'string' ? p.name.trim() : '';
  const operator = typeof p.operator === 'string' ? p.operator.trim() : '';
  const [x, z] = toModel(lon, lat);

  const t = typeof p.date === 'string' ? Date.parse(p.date) : NaN;
  const time = Number.isFinite(t) ? new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
  const age = stationAge_h({ time }, now);

  const ta = inRange(p.TA, TA_MIN_K, TA_MAX_K);
  const dw = inRange(p.DW, 0, 360);
  const rh = inRange(p.RH, 0, RH_MAX);
  let id = feature.id ?? p.shortName;
  id = typeof id === 'string' || finite(id) ? String(id) : '';
  if (!id) id = `${operator}:${name}:${lon.toFixed(5)},${lat.toFixed(5)}`;

  return {
    id,
    name,
    operator,
    lon,
    lat,
    ele_m: finite(c[2]) ? c[2] : finite(p.altitude) ? p.altitude : null,
    x: round(x, 1),
    z: round(z, 1),
    regionId: regionAt(regions, x, z)?.id ?? null,
    time,
    age_h: age === null ? null : round(age, 2),
    hs_cm: depth_cm(p.HS),
    hs24_cm: depthChange_cm(p.HSD_24),
    hs48_cm: depthChange_cm(p.HSD_48),
    hs72_cm: depthChange_cm(p.HSD_72),
    ta_c: ta === null ? null : round(ta - KELVIN, 1),
    wind_kmh: speed_kmh(p.VW),
    gust_kmh: speed_kmh(p.VW_MAX),
    windDir_deg: dw === null ? null : round(dw) % 360,
    rh_pct: rh === null ? null : Math.min(100, round(rh * 100)),
  };
}

/**
 * Feed GeoJSON -> Station[] in feed order, restricted to `box`. Tolerant: features without a
 * usable point are skipped, unknown or implausible values become null, nothing throws.
 * `wind_kmh` is the 3-hour mean wind and `gust_kmh` the strongest gust of the last 3 hours.
 * @param {object} geojson FeatureCollection of the linea feed
 * @param {{regions?: object[], now?: Date, box?: {west:number,east:number,south:number,north:number}}} [options]
 */
export function normalizeStations(geojson, { regions = [], now = new Date(), box = BBOX } = {}) {
  const features = Array.isArray(geojson?.features) ? geojson.features : [];
  const stations = [];
  for (const feature of features) {
    const station = normalizeFeature(feature, regions, now);
    if (!station) continue;
    if (station.lon < box.west || station.lon > box.east || station.lat < box.south || station.lat > box.north) continue;
    stations.push(station);
  }
  return stations;
}

const richness = (station) => MEASUREMENTS.reduce((n, key) => n + (station[key] !== null && station[key] !== undefined ? 1 : 0), 0);

/** True if `a` is the better record of one sensor: more measurements, then the fresher reading. */
function better(a, b) {
  const ra = richness(a), rb = richness(b);
  if (ra !== rb) return ra > rb;
  return (a.age_h ?? Infinity) < (b.age_h ?? Infinity);
}

/**
 * Drop stations that are the same sensor listed twice (closer than `dist_m` in the model plane and
 * within `dEle_m` in elevation). The record with more measurements stays, at the position of the
 * first one. Stations without an elevation are never merged.
 */
export function dedupeStations(stations, { dist_m = 50, dEle_m = 10 } = {}) {
  const kept = [];
  for (const station of stations) {
    const twin = kept.findIndex((k) =>
      finite(k.ele_m) && finite(station.ele_m) && Math.abs(k.ele_m - station.ele_m) <= dEle_m &&
      Math.hypot(k.x - station.x, k.z - station.z) <= dist_m);
    if (twin < 0) kept.push(station);
    else if (better(station, kept[twin])) kept[twin] = station;
  }
  return kept;
}
