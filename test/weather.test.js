import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SERIES_FIELDS, weatherUrl, normalizeWeather, summarizeWeather } from '../src/domain/weather.js';

const fixtures = resolve(import.meta.dirname, 'fixtures');
const fixture = (name) => JSON.parse(readFileSync(resolve(fixtures, `weather-${name}.json`), 'utf8'));

// Real Open-Meteo answers of 2026-11-28 20:30 UTC, saved byte for byte:
//   seamless  the app's own request (two points, icon_seamless, 4 days)
//   d2        the same points with models=icon_d2 (values end 48 h after the model run, then nulls)
//   imperial  one point (so a single object, not an array) in °F / ft / inch / mp/h with ISO local times
const seamless = fixture('2026-11-28');
const d2 = fixture('2026-11-28-icon-d2');
const imperial = fixture('2026-11-28-imperial');

const ROTWAND = { id: 'rotwand', lat: 47.6431, lon: 11.8703, ele_m: 1884 };
const ZUGSPITZE = { id: 'zugspitze', lat: 47.4211, lon: 10.9847, ele_m: 2962 };
const POINTS = [ROTWAND, ZUGSPITZE];
const SEAMLESS_URL =
  'https://api.open-meteo.com/v1/forecast?latitude=47.6431,47.4211&longitude=11.8703,10.9847&elevation=1884,2962' +
  '&hourly=temperature_2m,freezing_level_height,snowfall_height,snowfall,precipitation,wind_speed_10m,wind_gusts_10m,' +
  'wind_speed_850hPa,wind_direction_850hPa,wind_speed_700hPa,wind_direction_700hPa,cloud_cover,visibility' +
  '&models=icon_seamless&forecast_days=4&timeformat=unixtime&timezone=UTC';

const H = 3600;
const unix = (iso) => Date.parse(iso) / 1000;
const clone = (value) => JSON.parse(JSON.stringify(value));

/** Fails on NaN, ±Infinity and undefined anywhere inside a value. */
function assertClean(value, path = 'value') {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') return assert.ok(Number.isFinite(value), `${path} is ${value}`);
  assert.equal(typeof value, 'object', `${path} is ${typeof value}`);
  for (const [key, child] of Object.entries(value)) assertClean(child, `${path}.${key}`);
}

/** Hourly synthetic series starting at `start`; `fields` overrides single variables, the rest is null. */
function seriesOf(start, hours, fields = {}) {
  const series = { time: Array.from({ length: hours }, (_, i) => unix(start) + i * H) };
  for (const field of SERIES_FIELDS) series[field] = fields[field] ?? new Array(hours).fill(null);
  return series;
}
const filled = (hours, value) => new Array(hours).fill(value);

// --- weatherUrl -----------------------------------------------------------------------------------------------

test('weatherUrl: the request the real fixture was fetched with', () => {
  assert.equal(weatherUrl(POINTS), SEAMLESS_URL);
});

test('weatherUrl: coordinates are rounded to 4 decimals, elevation to whole metres', () => {
  const url = new URL(weatherUrl([{ id: 'a', lat: 47.643149, lon: 11.870251, ele_m: 1883.6 }]));
  assert.equal(url.searchParams.get('latitude'), '47.6431');
  assert.equal(url.searchParams.get('longitude'), '11.8703');
  assert.equal(url.searchParams.get('elevation'), '1884');
});

test('weatherUrl: a point without elevation falls back to the grid-cell height (elevation=nan)', () => {
  const url = new URL(weatherUrl([ROTWAND, { id: 'b', lat: 47.5, lon: 11 }, { id: 'c', lat: 47.5, lon: 11, ele_m: null }]));
  assert.equal(url.searchParams.get('elevation'), '1884,nan,nan');
});

test('weatherUrl: model and range can be overridden, bad input is refused', () => {
  const url = new URL(weatherUrl(POINTS, { model: 'icon_d2', days: 3 }));
  assert.equal(url.searchParams.get('models'), 'icon_d2');
  assert.equal(url.searchParams.get('forecast_days'), '3');
  assert.throws(() => weatherUrl([]), RangeError);
  assert.throws(() => weatherUrl([{ id: 'x', lat: NaN, lon: 11, ele_m: 1000 }]), TypeError);
  assert.throws(() => weatherUrl([{ id: 'x', lat: 47.5, ele_m: 1000 }]), TypeError);
});

test('weatherUrl: the real answer carries exactly the requested hourly variables in the expected units', () => {
  const requested = new URL(SEAMLESS_URL).searchParams.get('hourly').split(',');
  assert.equal(requested.length, SERIES_FIELDS.length);
  for (const location of seamless) {
    assert.deepEqual(Object.keys(location.hourly), ['time', ...requested]);
    assert.deepEqual(location.hourly_units, {
      time: 'unixtime', temperature_2m: '°C', freezing_level_height: 'm', snowfall_height: 'm', snowfall: 'cm',
      precipitation: 'mm', wind_speed_10m: 'km/h', wind_gusts_10m: 'km/h', wind_speed_850hPa: 'km/h',
      wind_direction_850hPa: '°', wind_speed_700hPa: 'km/h', wind_direction_700hPa: '°', cloud_cover: '%',
      visibility: 'm',
    });
  }
});

// --- normalizeWeather -----------------------------------------------------------------------------------------

test('normalizeWeather: real two-point answer becomes one series per point id', () => {
  const weather = normalizeWeather(seamless, POINTS);
  assert.deepEqual(Object.keys(weather), ['rotwand', 'zugspitze']);
  for (const [i, id] of ['rotwand', 'zugspitze'].entries()) {
    const series = weather[id];
    assert.deepEqual(Object.keys(series), ['time', ...SERIES_FIELDS]);
    assert.equal(series.time.length, 96);
    assert.equal(series.time[0], unix('2026-11-28T00:00:00Z'));
    assert.ok(series.time.every((t, k) => k === 0 || t - series.time[k - 1] === H), 'hourly and ascending');
    for (const field of SERIES_FIELDS) {
      assert.equal(series[field].length, 96, `${id}.${field} length`);
      assert.ok(series[field].every((v) => v === null || Number.isFinite(v)), `${id}.${field} values`);
      assert.equal(series[field].filter((v) => v === null).length, 0, `${id}.${field}: icon_seamless has no gaps`);
    }
    // Values are already in the target units; only fractional metres from the model blend get rounded.
    const raw = seamless[i].hourly;
    assert.deepEqual(series.temp_c, raw.temperature_2m);
    assert.deepEqual(series.snowfall_cm, raw.snowfall);
    assert.deepEqual(series.precip_mm, raw.precipitation);
    assert.deepEqual(series.wind700_kmh, raw.wind_speed_700hPa);
    assert.deepEqual(series.windDir700_deg, raw.wind_direction_700hPa);
    assert.deepEqual(series.gust10_kmh, raw.wind_gusts_10m);
    assert.deepEqual(series.cloud_pct, raw.cloud_cover);
    assert.deepEqual(series.freezingLevel_m, raw.freezing_level_height.map((v) => Math.round(v)));
    assertClean(series);
  }
  assert.equal(weather.rotwand.temp_c[20], -9.8);
  assert.equal(weather.zugspitze.temp_c[0], -16.3);
  assert.equal(weather.zugspitze.freezingLevel_m[0], 1470);
  assert.equal(weather.rotwand.visibility_m[20], 24460);
});

test('normalizeWeather: a single-point answer is one object, not an array', () => {
  assert.equal(Array.isArray(imperial), false, 'the imperial fixture is a real single-point answer');
  const both = normalizeWeather(seamless, POINTS);
  assert.deepEqual(normalizeWeather(seamless[0], [ROTWAND]), { rotwand: both.rotwand });
});

test('normalizeWeather: icon_d2 ends 48 h after the model run, the rest of the range is null', () => {
  const weather = normalizeWeather(d2, POINTS);
  for (const id of ['rotwand', 'zugspitze']) {
    const series = weather[id];
    assert.equal(series.time.length, 72);
    assert.equal(series.time[66], unix('2026-11-30T18:00:00Z'));
    for (const field of SERIES_FIELDS) {
      assert.equal(series[field].length, 72);
      assert.ok(series[field].slice(0, 67).every((v) => Number.isFinite(v)), `${id}.${field}: 67 hours of data`);
      assert.deepEqual(series[field].slice(67), [null, null, null, null, null], `${id}.${field}: nulls at the end`);
    }
    assertClean(series);
  }
});

test('normalizeWeather: units are converted (real °F / ft / inch / mp/h answer with ISO local times)', () => {
  assert.deepEqual(imperial.hourly_units, {
    time: 'iso8601', temperature_2m: '°F', freezing_level_height: 'ft', snowfall_height: 'ft', snowfall: 'inch',
    precipitation: 'inch', wind_speed_10m: 'mp/h', wind_gusts_10m: 'mp/h', wind_speed_850hPa: 'mp/h',
    wind_direction_850hPa: '°', wind_speed_700hPa: 'mp/h', wind_direction_700hPa: '°', cloud_cover: '%',
    visibility: 'ft',
  });
  assert.equal(imperial.utc_offset_seconds, 3600);
  // Reference: the metric icon_d2 answer of the same second. (The four-day icon_seamless answer differs from
  // both by a few metres and tenths of a degree in the hours where Open-Meteo blends model runs.)
  const metric = normalizeWeather(d2, POINTS).rotwand;
  const converted = normalizeWeather(imperial, [ROTWAND]).rotwand;
  // "2026-11-28T00:00" is Berlin local time: one hour before the UTC series starts.
  assert.equal(converted.time.length, 48);
  assert.equal(converted.time[0], unix('2026-11-27T23:00:00Z'));
  assert.equal(converted.time[1], metric.time[0]);
  // The API rounds after converting, so the way back is only exact within that rounding.
  const tolerance = {
    temp_c: 0.11, freezingLevel_m: 1, snowfallHeight_m: 1, snowfall_cm: 0.02, precip_mm: 0.11, wind10_kmh: 0.11,
    gust10_kmh: 0.11, wind850_kmh: 0.11, windDir850_deg: 0, wind700_kmh: 0.11, windDir700_deg: 0, cloud_pct: 0,
    visibility_m: 1,
  };
  for (const field of SERIES_FIELDS) {
    for (let i = 1; i < 48; i++) {
      const delta = Math.abs(converted[field][i] - metric[field][i - 1]);
      assert.ok(delta <= tolerance[field], `${field}[${i}]: ${converted[field][i]} vs ${metric[field][i - 1]}`);
    }
  }
  assertClean(converted);
});

test('normalizeWeather: m/s and knots are converted, an unknown unit yields nulls instead of wrong numbers', () => {
  const location = {
    hourly_units: { time: 'unixtime', wind_speed_10m: 'm/s', wind_gusts_10m: 'kn', wind_speed_700hPa: 'furlong/fortnight' },
    hourly: { time: [0, H], wind_speed_10m: [10, 2.5], wind_gusts_10m: [10, 20], wind_speed_700hPa: [5, 6] },
  };
  const series = normalizeWeather(location, [{ id: 'p' }]).p;
  assert.deepEqual(series.wind10_kmh, [36, 9]);
  assert.deepEqual(series.gust10_kmh, [18.5, 37]);
  assert.deepEqual(series.wind700_kmh, [null, null]);
});

test('normalizeWeather: a missing variable becomes an array of nulls', () => {
  const answer = clone(seamless);
  delete answer[0].hourly.snowfall_height;
  delete answer[0].hourly_units.snowfall_height;
  delete answer[1].hourly_units; // no units at all: the request never changes them, so the defaults are assumed
  const weather = normalizeWeather(answer, POINTS);
  assert.deepEqual(weather.rotwand.snowfallHeight_m, new Array(96).fill(null));
  assert.equal(weather.rotwand.temp_c[20], -9.8);
  assert.equal(weather.zugspitze.temp_c[0], -16.3);
  assertClean(weather);
});

test('normalizeWeather: broken values and shapes never throw', () => {
  const location = {
    hourly_units: { time: 'unixtime', temperature_2m: '°C', cloud_cover: '%' },
    hourly: {
      time: [0, H, 'not a time', 3 * H],
      temperature_2m: [1.5, 'warm', -2, NaN], // strings and NaN are not values
      cloud_cover: [10], // shorter than the time axis
      visibility: 'far', // not an array
    },
  };
  const series = normalizeWeather([location], [{ id: 'p' }]).p;
  assert.deepEqual(series.time, [0, H, 3 * H], 'the row without a readable time is dropped');
  assert.deepEqual(series.temp_c, [1.5, null, null]);
  assert.deepEqual(series.cloud_pct, [10, null, null]);
  assert.deepEqual(series.visibility_m, [null, null, null]);
  assertClean(series);

  const empty = { time: [], ...Object.fromEntries(SERIES_FIELDS.map((field) => [field, []])) };
  const error = { error: true, reason: 'Invalid value' }; // Open-Meteo's HTTP 400 body
  for (const bad of [null, undefined, 'text', 42, error, [], [null], [{}], [{ hourly: null }], [{ hourly: { time: 7 } }]]) {
    assert.deepEqual(normalizeWeather(bad, [{ id: 'p' }]), { p: empty }, JSON.stringify(bad) ?? 'undefined');
  }
  // Fewer locations than points: the surplus points get an empty series.
  assert.deepEqual(normalizeWeather([seamless[0]], POINTS).zugspitze, empty);
  assert.deepEqual(normalizeWeather(seamless, null), {});
  assert.deepEqual(normalizeWeather(seamless, []), {});
});

// --- summarizeWeather -----------------------------------------------------------------------------------------

test('summarizeWeather: real data, Rotwand on 28 Nov 2026 at 21:20 Berlin time', () => {
  const summary = summarizeWeather(normalizeWeather(seamless, POINTS).rotwand, new Date('2026-11-28T20:20:00Z'));
  assert.deepEqual(summary.current, {
    time: '2026-11-28T20:00:00Z', temp_c: -9.8, freezingLevel_m: 2080, snowfallHeight_m: 870, snowfall_cm: 0,
    precip_mm: 0, wind10_kmh: 4.1, gust10_kmh: 19.8, wind850_kmh: 16.8, windDir850_deg: 139, wind700_kmh: 21.9,
    windDir700_deg: 97, cloud_pct: 0, visibility_m: 24460,
  });
  assert.deepEqual(summary.next24, {
    hours: 24, snowfall_cm: 0, precip_mm: 0, freezingLevelMin_m: 2075, freezingLevelMax_m: 2720,
    snowfallHeightMin_m: null, snowfallHeightMax_m: null, // a dry day: no snowfall line
    wind700Max_kmh: 24.4, wind700MaxDir_deg: 299, gustMax_kmh: 21.2, cloudMean_pct: 57, visibilityMin_m: 21500,
  });
  assert.deepEqual(summary.next48, {
    hours: 48, snowfall_cm: 1.9, precip_mm: 2.8, freezingLevelMin_m: 1150, freezingLevelMax_m: 2720,
    snowfallHeightMin_m: 1220, snowfallHeightMax_m: 1290, // the six wet hours of 30 Nov, 06:00 to 11:00 UTC
    wind700Max_kmh: 24.4, wind700MaxDir_deg: 299, gustMax_kmh: 26.6, cloudMean_pct: 77, visibilityMin_m: 240,
  });
  assert.deepEqual(summary.days, [
    // The UTC series starts at 01:00 Berlin time, so today lacks its first hour.
    { date: '2026-11-28', hours: 23, snowfall_cm: 0, tempMin_c: -10.5, tempMax_c: -5.8, freezingLevelMin_m: 830,
      freezingLevelMax_m: 2470, snowfallHeightMin_m: null, snowfallHeightMax_m: null,
      wind700Max_kmh: 24.3, wind700MaxDir_deg: 96, cloudMean_pct: 46 },
    { date: '2026-11-29', hours: 24, snowfall_cm: 0, tempMin_c: -10.7, tempMax_c: -1.3, freezingLevelMin_m: 1888,
      freezingLevelMax_m: 2720, snowfallHeightMin_m: null, snowfallHeightMax_m: null,
      wind700Max_kmh: 24.4, wind700MaxDir_deg: 299, cloudMean_pct: 66 },
    { date: '2026-11-30', hours: 24, snowfall_cm: 1.9, tempMin_c: -7.6, tempMax_c: -3.4, freezingLevelMin_m: 1060,
      freezingLevelMax_m: 1750, snowfallHeightMin_m: 1220, snowfallHeightMax_m: 1290,
      wind700Max_kmh: 21.7, wind700MaxDir_deg: 336, cloudMean_pct: 93 },
  ]);
  assertClean(summary);
});

test('summarizeWeather: real data, Zugspitze', () => {
  const summary = summarizeWeather(normalizeWeather(seamless, POINTS).zugspitze, new Date('2026-11-28T20:20:00Z'));
  assert.equal(summary.current.temp_c, -8);
  assert.deepEqual(summary.next48, {
    hours: 48, snowfall_cm: 4.4, precip_mm: 6.4, freezingLevelMin_m: 1410, freezingLevelMax_m: 2750,
    snowfallHeightMin_m: 2000, snowfallHeightMax_m: 2100,
    wind700Max_kmh: 24.4, wind700MaxDir_deg: 297, gustMax_kmh: 28.1, cloudMean_pct: 77, visibilityMin_m: 380,
  });
  assert.deepEqual(summary.next24.snowfallHeightMin_m, null);
  assert.deepEqual(summary.next24.snowfallHeightMax_m, null);
  const figures = (day) => [day.date, day.hours, day.snowfall_cm, day.cloudMean_pct, day.snowfallHeightMin_m, day.snowfallHeightMax_m];
  assert.deepEqual(summary.days.map(figures), [
    ['2026-11-28', 23, 0, 0, null, null],
    ['2026-11-29', 24, 0, 70, null, null],
    ['2026-11-30', 24, 4.4, 90, 2000, 2100],
  ]);
  assertClean(summary);
});

test('summarizeWeather: the end of the icon_d2 range shows up as fewer hours, never as NaN', () => {
  const series = normalizeWeather(d2, POINTS).rotwand;
  const evening = summarizeWeather(series, new Date('2026-11-28T20:20:00Z'));
  assert.equal(evening.next24.hours, 24);
  assert.equal(evening.next48.hours, 46);
  assert.equal(evening.next48.snowfall_cm, 1.9);
  assert.deepEqual(evening.days.map((day) => [day.date, day.hours]), [['2026-11-28', 23], ['2026-11-29', 24], ['2026-11-30', 20]]);
  assertClean(evening);

  const nextDay = summarizeWeather(series, new Date('2026-11-29T20:20:00Z'));
  assert.equal(nextDay.next24.hours, 22);
  assert.equal(nextDay.next48.hours, 22);
  assert.equal(nextDay.next48.freezingLevelMin_m, 1210);
  assert.deepEqual(nextDay.days.map((day) => [day.date, day.hours]), [['2026-11-29', 24], ['2026-11-30', 20]], 'a day without data is left out');
  assertClean(nextDay);

  // Past the end of the data: nothing is current, the windows are empty.
  const later = summarizeWeather(series, new Date('2026-11-30T20:20:00Z'));
  assert.equal(later.current, null);
  assert.equal(later.next24.hours, 0);
  assert.equal(later.next24.snowfall_cm, null);
  assertClean(later);
});

test('summarizeWeather: no data gives nulls and empty lists', () => {
  const nothing = {
    hours: 0, snowfall_cm: null, precip_mm: null, freezingLevelMin_m: null, freezingLevelMax_m: null,
    snowfallHeightMin_m: null, snowfallHeightMax_m: null,
    wind700Max_kmh: null, wind700MaxDir_deg: null, gustMax_kmh: null, cloudMean_pct: null, visibilityMin_m: null,
  };
  const expected = { current: null, next24: nothing, next48: nothing, days: [] };
  const now = new Date('2026-11-28T20:20:00Z');
  assert.deepEqual(summarizeWeather(seriesOf('2026-11-28T00:00:00Z', 0), now), expected);
  assert.deepEqual(summarizeWeather(seriesOf('2026-11-28T00:00:00Z', 72), now), expected, 'a time axis without any value');
  assert.deepEqual(summarizeWeather(null, now), expected);
  assert.deepEqual(summarizeWeather({}, now), expected);
  assert.deepEqual(summarizeWeather(normalizeWeather(seamless, POINTS).rotwand, new Date(NaN)), expected);
});

test('summarizeWeather: windows cover (now, now + 24 h] and count only hours with data', () => {
  const hours = 72;
  const snowfall_cm = filled(hours, 0.5);
  const precip_mm = filled(hours, 1);
  snowfall_cm[13] = null; // 13:00, inside the next 24 h
  precip_mm[13] = null;
  const series = seriesOf('2026-01-10T00:00:00Z', hours, { snowfall_cm, precip_mm });
  const summary = summarizeWeather(series, new Date('2026-01-10T12:00:00Z'));
  // Stamps 13:00 .. 12:00 of the next day; 12:00 itself is excluded, 13:00 has no data.
  assert.equal(summary.next24.hours, 23);
  assert.equal(summary.next24.snowfall_cm, 11.5);
  assert.equal(summary.next24.precip_mm, 23);
  assert.equal(summary.next48.hours, 47);
  assert.equal(summary.next48.snowfall_cm, 23.5);
  assert.equal(summary.next24.gustMax_kmh, null, 'a variable without data stays null');
  assert.equal(summary.next24.cloudMean_pct, null);
  assert.equal(summary.current.time, '2026-01-10T12:00:00Z');
  assert.equal(summary.current.snowfall_cm, 0.5);
  assert.equal(summary.current.temp_c, null);
  assertClean(summary);
});

test('summarizeWeather: strongest 700 hPa wind comes with the direction of that hour', () => {
  const hours = 48;
  const wind700_kmh = filled(hours, 10);
  const windDir700_deg = filled(hours, 180);
  wind700_kmh[5] = 80; // before now: must not count for the windows
  windDir700_deg[5] = 90;
  wind700_kmh[20] = 55;
  windDir700_deg[20] = 315;
  wind700_kmh[40] = 60; // 16:00 on the second day: inside 48 h, outside 24 h
  windDir700_deg[40] = null; // and without a direction
  const series = seriesOf('2026-01-10T00:00:00Z', hours, { wind700_kmh, windDir700_deg });
  const summary = summarizeWeather(series, new Date('2026-01-10T12:00:00Z'));
  assert.equal(summary.next24.wind700Max_kmh, 55);
  assert.equal(summary.next24.wind700MaxDir_deg, 315);
  assert.equal(summary.next48.wind700Max_kmh, 60);
  assert.equal(summary.next48.wind700MaxDir_deg, null);
  assert.equal(summary.days[0].wind700Max_kmh, 80, 'a calendar day includes the hours before now');
  assert.equal(summary.days[0].wind700MaxDir_deg, 90);
  assertClean(summary);
});

test('summarizeWeather: current is the nearest hour, the earlier one on a tie', () => {
  const series = seriesOf('2026-01-10T00:00:00Z', 24, { temp_c: Array.from({ length: 24 }, (_, i) => i) });
  const at = (iso) => summarizeWeather(series, new Date(iso)).current;
  assert.equal(at('2026-01-10T05:29:00Z').temp_c, 5);
  assert.equal(at('2026-01-10T05:30:00Z').temp_c, 5);
  assert.equal(at('2026-01-10T05:31:00Z').temp_c, 6);
  assert.equal(at('2026-01-09T23:30:00Z').temp_c, 0, 'half an hour before the first value');
  assert.equal(at('2026-01-10T23:59:00Z').temp_c, 23);
  assert.equal(at('2026-01-09T22:00:00Z'), null, 'more than an hour away from any value');
  assert.equal(at('2026-01-11T01:00:00Z'), null);
});

test('summarizeWeather: days are Europe/Berlin calendar days, also across the switch to summer time', () => {
  // 28 March 2027: clocks jump from 02:00 to 03:00, the Berlin day has 23 hours.
  const hours = 96;
  const temp_c = Array.from({ length: hours }, (_, i) => i);
  const series = seriesOf('2027-03-26T23:00:00Z', hours, { temp_c, cloud_pct: filled(hours, 50) });
  const summary = summarizeWeather(series, new Date('2027-03-27T08:00:00Z'));
  assert.deepEqual(summary.days.map((day) => [day.date, day.hours, day.tempMin_c, day.tempMax_c]), [
    ['2027-03-27', 24, 0, 23],
    ['2027-03-28', 23, 24, 46],
    ['2027-03-29', 24, 47, 70],
  ]);
  assert.equal(summary.days[0].cloudMean_pct, 50);
  assert.equal(summary.days[0].snowfall_cm, null);
  assert.equal(summary.days.length, 3, 'at most three days although the series has a fourth');
  // Just after midnight in Berlin the UTC date is still the day before.
  assert.equal(summarizeWeather(series, new Date('2027-03-27T23:30:00Z')).days[0].date, '2027-03-28');
  assertClean(summary);
});

test('summarizeWeather: snowfall is the sum of the preceding hour, so the midnight value belongs to the old day', () => {
  const hours = 72;
  const snowfall_cm = filled(hours, 0);
  snowfall_cm[24] = 2; // stamped 11 Jan 00:00 Berlin time: fell on 10 Jan between 23:00 and 24:00
  snowfall_cm[30] = 3; // 11 Jan 06:00
  const series = seriesOf('2026-01-09T23:00:00Z', hours, { snowfall_cm, temp_c: filled(hours, -5) });
  const summary = summarizeWeather(series, new Date('2026-01-10T09:00:00Z'));
  assert.deepEqual(summary.days.map((day) => [day.date, day.hours, day.snowfall_cm]), [
    ['2026-01-10', 24, 2],
    ['2026-01-11', 24, 3],
    ['2026-01-12', 24, 0],
  ]);
});

test('summarizeWeather: the snowfall line spans only the hours with precipitation', () => {
  const hours = 72;
  const precip_mm = filled(hours, 0);
  const snowfallHeight_m = filled(hours, 3000); // dry hours carry a value too: it must not count
  const wet = (i, mm, height_m) => {
    precip_mm[i] = mm;
    snowfallHeight_m[i] = height_m;
  };
  // The series starts on 10 Jan at 00:00 Berlin time; now is index 10.
  wet(5, 2, 400); // before now: counts for the day, not for the windows
  wet(12, 1, 1400);
  wet(14, 0.1, 900);
  wet(15, 3, null); // wet, but no snowfall height: skipped
  wet(16, null, 200); // no precipitation value: skipped
  wet(24, 1, 1800); // stamped 11 Jan 00:00: the precipitation fell on 10 Jan
  wet(40, 2, 2100); // 11 Jan 16:00: inside 48 h, outside 24 h
  const series = seriesOf('2026-01-09T23:00:00Z', hours, { precip_mm, snowfallHeight_m });
  const summary = summarizeWeather(series, new Date('2026-01-10T09:00:00Z'));
  assert.deepEqual([summary.next24.snowfallHeightMin_m, summary.next24.snowfallHeightMax_m], [900, 1800]);
  assert.deepEqual([summary.next48.snowfallHeightMin_m, summary.next48.snowfallHeightMax_m], [900, 2100]);
  assert.deepEqual(summary.days.map((day) => [day.date, day.snowfallHeightMin_m, day.snowfallHeightMax_m]), [
    ['2026-01-10', 400, 1800], // the same hours as the day's sums: stamps 01:00 to 24:00
    ['2026-01-11', 2100, 2100],
    ['2026-01-12', null, null],
  ]);
  assertClean(summary);

  // A single wet hour gives the same value twice; a wet hour without any snowfall height gives nulls.
  const one = seriesOf('2026-01-10T00:00:00Z', 24, { precip_mm: filled(24, 0).with(15, 1), snowfallHeight_m: filled(24, 1500) });
  const single = summarizeWeather(one, new Date('2026-01-10T12:00:00Z')).next24;
  assert.deepEqual([single.snowfallHeightMin_m, single.snowfallHeightMax_m], [1500, 1500]);
  const blind = summarizeWeather(seriesOf('2026-01-10T00:00:00Z', 24, { precip_mm: filled(24, 1) }), new Date('2026-01-10T12:00:00Z'));
  assert.deepEqual([blind.next24.snowfallHeightMin_m, blind.next24.snowfallHeightMax_m], [null, null]);
  assert.deepEqual([blind.days[0].snowfallHeightMin_m, blind.days[0].snowfallHeightMax_m], [null, null]);
});
