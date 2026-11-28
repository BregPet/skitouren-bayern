import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DASH, fmtNumber, fmtInt, fmtEle, fmtEleRange, fmtAscent, fmtLength, fmtKm, fmtPercent, fmtCm, fmtDeltaCm, fmtTemp,
  fmtTempRange, fmtSpeed, fmtDeg, fmtVisibility, fmtAge, fmtAgeSince, aspectName, sectorName, aspectList, windDirName,
  fmtWind, berlinDay, fmtTime, fmtClock, fmtDate, fmtDateLong, fmtWeekdayDate, fmtDateTime, fmtDay,
} from '../src/app/format.js';

// A unit is glued to its number with a no-break space; the words around it keep normal spaces.
const nb = (text) => text.replace(/ (m|km|cm|Hm|%|°C|km\/h|Uhr|min|h|Tagen|Tag)(?!\p{L})/gu, '\u00a0$1');

test('numbers: German grouping and decimal comma, a real minus sign', () => {
  assert.equal(fmtInt(1884), '1.884');
  assert.equal(fmtInt(791.4), '791');
  assert.equal(fmtNumber(6.626, 1), '6,6');
  assert.equal(fmtNumber(12345.6, 1), '12.345,6');
  assert.equal(fmtNumber(-4.26, 1), '−4,3');
  assert.equal(fmtNumber(-0.01, 1), '0,0', 'no negative zero');
});

test('missing values print a dash, never null or NaN', () => {
  for (const fn of [fmtInt, fmtEle, fmtAscent, fmtLength, fmtKm, fmtPercent, fmtCm, fmtDeltaCm, fmtTemp, fmtSpeed,
    fmtDeg, fmtVisibility, fmtAge, aspectName, windDirName, fmtTime, fmtClock, fmtDate, fmtDateLong, fmtWeekdayDate,
    fmtDay]) {
    for (const bad of [null, undefined, NaN, Infinity, 'x', {}]) {
      assert.equal(fn(bad), DASH, `${fn.name}(${String(bad)})`);
    }
  }
  assert.equal(fmtNumber(null, 1), DASH);
  assert.equal(fmtEleRange(null, null), DASH);
  assert.equal(fmtTempRange(null, 3), DASH);
  assert.equal(fmtWind(null, 90), DASH);
  assert.equal(fmtDateTime(null, new Date()), DASH);
  assert.equal(fmtAgeSince('not a date', new Date()), DASH);
});

test('elevations, ascent, lengths', () => {
  assert.equal(fmtEle(1884), nb('1.884 m'));
  assert.equal(fmtEle(1323.6), nb('1.324 m'));
  assert.equal(fmtEleRange(1220, 1290), nb('1.220 bis 1.290 m'));
  assert.equal(fmtEleRange(2080, 2080), nb('2.080 m'));
  assert.equal(fmtEleRange(null, 2080), nb('2.080 m'));
  assert.equal(fmtAscent(791), nb('791 Hm'));
  assert.equal(fmtAscent(4710), nb('4.710 Hm'));
  assert.equal(fmtLength(6626), nb('6,6 km'));
  assert.equal(fmtLength(44185), nb('44,2 km'));
  assert.equal(fmtLength(850), nb('850 m'));
  assert.equal(fmtLength(123456), nb('123 km'));
  assert.equal(fmtKm(0.3), nb('0,3 km'));
  assert.equal(fmtKm(9), nb('9,0 km'));
  assert.equal(fmtKm(24.6), nb('25 km'));
});

test('shares as percent', () => {
  assert.equal(fmtPercent(0.154), nb('15 %'));
  assert.equal(fmtPercent(1), nb('100 %'));
  assert.equal(fmtPercent(0), nb('0 %'));
  assert.equal(fmtPercent(0.003), nb('unter 1 %'));
  assert.equal(fmtPercent(0.997), nb('über 99 %'));
});

test('snow depth, change, temperature, speed, angle, visibility', () => {
  assert.equal(fmtCm(14), nb('14 cm'));
  assert.equal(fmtCm(55.9), nb('56 cm'));
  assert.equal(fmtCm(1.9, 1), nb('1,9 cm'));
  assert.equal(fmtDeltaCm(3), nb('+3 cm'));
  assert.equal(fmtDeltaCm(-1), nb('−1 cm'));
  assert.equal(fmtDeltaCm(-0.3), nb('±0 cm'));
  assert.equal(fmtDeltaCm(0), nb('±0 cm'));
  assert.equal(fmtTemp(-4.2), nb('−4,2 °C'));
  assert.equal(fmtTemp(-9.8, 0), nb('−10 °C'));
  assert.equal(fmtTemp(0.04), nb('0,0 °C'));
  assert.equal(fmtTempRange(-10.6, -5.8), nb('−11 bis −6 °C'));
  assert.equal(fmtSpeed(21.9), nb('22 km/h'));
  assert.equal(fmtDeg(34.4), '34°');
  assert.equal(fmtVisibility(240), nb('240 m'));
  assert.equal(fmtVisibility(2440), nb('2,4 km'));
  assert.equal(fmtVisibility(24460), nb('24 km'));
});

test('ages', () => {
  assert.equal(fmtAge(0.005), 'gerade eben');
  assert.equal(fmtAge(0.55), nb('vor 33 min'));
  assert.equal(fmtAge(35 / 60), nb('vor 35 min'));
  assert.equal(fmtAge(1.4), nb('vor 84 min'));
  assert.equal(fmtAge(1.88), nb('vor 2 h'));
  assert.equal(fmtAge(30), nb('vor 30 h'));
  assert.equal(fmtAge(49), nb('vor 2 Tagen'));
  assert.equal(fmtAge(24 * 30), nb('vor 30 Tagen'));
  assert.equal(fmtAge(-2), 'gerade eben', 'a reading stamped ahead of the clock');
  assert.equal(fmtAgeSince('2026-11-28T19:20:00Z', new Date('2026-11-28T19:53:00Z')), nb('vor 33 min'));
});

test('aspects and wind directions use German sector names', () => {
  assert.deepEqual([0, 45, 90, 135, 180, 225, 270, 315].map(aspectName), ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW']);
  assert.equal(aspectName(350), 'N');
  assert.equal(aspectName(22.4), 'N');
  assert.equal(aspectName(22.6), 'NO');
  assert.equal(aspectName(-45), 'NW');
  assert.equal(sectorName('NE'), 'NO');
  assert.equal(sectorName('E'), 'O');
  assert.equal(sectorName('SE'), 'SO');
  assert.equal(sectorName(7), 'NW');
  assert.equal(sectorName('??'), DASH);
  assert.equal(aspectList(['N', 'NE', 'E', 'NW']), 'N, NO, O, NW');
  assert.equal(aspectList([]), DASH);
  assert.equal(windDirName(97), 'O');
  assert.equal(windDirName(299), 'NW');
  assert.equal(fmtWind(21.9, 97), nb('22 km/h aus O'));
  assert.equal(fmtWind(21.9, null), nb('22 km/h'));
  assert.equal(fmtWind(0.2, 0), 'windstill');
});

test('dates and times are Europe/Berlin', () => {
  const winter = '2026-11-28T19:53:00Z'; // 20:53 CET
  const summer = '2026-04-08T15:00:00Z'; // 17:00 CEST
  assert.equal(berlinDay(winter), '2026-11-28');
  assert.equal(berlinDay('2026-11-28T23:30:00Z'), '2026-11-29', 'after midnight in Berlin');
  assert.equal(fmtTime(winter), '20:53');
  assert.equal(fmtClock(summer), nb('17:00 Uhr'));
  assert.equal(fmtDate(winter), '28.11.2026');
  assert.equal(fmtDateLong(winter), 'Samstag, 28. November 2026');
  assert.equal(fmtWeekdayDate(summer), 'Mi., 08.04.');
  assert.equal(fmtDay('2026-11-30'), 'Mo., 30.11.');
  assert.equal(fmtTime(new Date(winter)), '20:53', 'Date objects');
  assert.equal(fmtTime(Date.parse(winter)), '20:53', 'epoch milliseconds');
});

test('fmtDateTime drops the date on the same Berlin day and adds the year in another year', () => {
  const now = new Date('2026-11-28T19:53:00Z');
  assert.equal(fmtDateTime('2026-11-28T16:00:00Z', now), nb('17:00 Uhr'));
  assert.equal(fmtDateTime('2026-11-29T16:00:00Z', now), `So., 29.11., ${nb('17:00 Uhr')}`);
  assert.equal(fmtDateTime('2027-01-02T08:00:00Z', now), `Sa., 02.01.2027, ${nb('09:00 Uhr')}`);
  assert.equal(fmtDateTime('2026-11-28T16:00:00Z', null), `Sa., 28.11., ${nb('17:00 Uhr')}`, 'without a reference day');
});
