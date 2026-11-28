import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTourName, mapDifficulty, selectCandidate, isRoundTrip, flagNames, MIN_TOUR_LENGTH_M } from '../src/domain/tours.js';

test('cleanTourName: drops route words and tidies separators', () => {
  assert.equal(cleanTourName('Skitour Hochplatte'), 'Hochplatte');
  assert.equal(cleanTourName('Schitour Schönkahler'), 'Schönkahler');
  assert.equal(cleanTourName('Skiroute Hinteres Hörnle'), 'Hinteres Hörnle');
  assert.equal(cleanTourName('Route Kreuzspitze'), 'Kreuzspitze');
  assert.equal(cleanTourName('Seekarkreuz Skitour'), 'Seekarkreuz');
  assert.equal(cleanTourName('11 - Skitour Grasgehren-Riedberger Horn'), 'Grasgehren – Riedberger Horn');
  assert.equal(cleanTourName('Skitour Hochgrat - Aufstieg'), 'Hochgrat');
  assert.equal(cleanTourName('Spitzingsee - Rotwand'), 'Spitzingsee – Rotwand');
  assert.equal(cleanTourName('Skitour Teufelstättkopf/Hütte'), 'Teufelstättkopf / Hütte');
  assert.equal(cleanTourName('Skitourenabend Sudelfeld Route 1'), 'Skitourenabend Sudelfeld Route 1');
  assert.equal(cleanTourName("Rotwand Reib'n"), "Rotwand Reib'n");
  assert.equal(cleanTourName('  Hinteres   Hörndl '), 'Hinteres Hörndl');
  assert.equal(cleanTourName(null), '');
});

test('mapDifficulty', () => {
  assert.equal(mapDifficulty('easy'), 'leicht');
  assert.equal(mapDifficulty('novice'), 'leicht');
  assert.equal(mapDifficulty('intermediate'), 'mittel');
  assert.equal(mapDifficulty('advanced'), 'schwer');
  assert.equal(mapDifficulty('extreme'), 'schwer');
  assert.equal(mapDifficulty(undefined), null);
  assert.equal(mapDifficulty('whatever'), null);
});

test('selectCandidate: flags, length, hand choices', () => {
  const base = { id: 'osm:r1', name: 'A', flags: [], length_m: 4000 };
  assert.deepEqual(selectCandidate(base), { take: true, reason: 'rule' });
  assert.equal(selectCandidate({ ...base, name: null }).take, false);
  assert.equal(selectCandidate({ ...base, flags: ['duplicate-of:osm:r2'] }).reason, 'flag duplicate-of');
  assert.equal(selectCandidate({ ...base, flags: ['piste-tour', 'variants-long', 'bridged-gap', 'fixme'] }).take, true);
  assert.equal(selectCandidate({ ...base, length_m: MIN_TOUR_LENGTH_M - 1 }).take, false);
  assert.equal(selectCandidate({ ...base, flags: ['multi-fragment'] }, { include: ['osm:r1'] }).reason, 'included by hand');
  assert.match(selectCandidate(base, { exclude: { 'osm:r1': 'same as r2' } }).reason, /same as r2/);
  assert.equal(selectCandidate(base, { include: ['osm:r1'], exclude: { 'osm:r1': 'x' } }).take, false, 'exclude wins');
  assert.deepEqual(flagNames(['part-of:osm:w3', 'short']), ['part-of', 'short']);
});

test('isRoundTrip: whole line much longer than the way up, top in the middle', () => {
  assert.equal(isRoundTrip(5500, 12700, 0.45), true); // Rotwand Reib'n
  assert.equal(isRoundTrip(6600, 6600, 1), false); // plain summit tour
  assert.equal(isRoundTrip(3000, 5000, 0.95), false); // long variant, but the top is at the end
  assert.equal(isRoundTrip(4000, 5000, 0.5), false); // not much longer
});
