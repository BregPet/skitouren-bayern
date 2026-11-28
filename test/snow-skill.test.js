import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { normalizeStations } from '../src/domain/stations.js';
import { fitSnow, snowSkill } from '../src/domain/snow.js';
import { buildRegions } from '../src/domain/regions.js';

const root = resolve(import.meta.dirname, '..');
const json = (p) => JSON.parse(readFileSync(resolve(root, p), 'utf8'));

test('snowSkill: the real evening of 28.11.2026 is drawn at about two thirds strength', () => {
  const regions = buildRegions(json('data/raw/regions/DE-BY_micro-regions.geojson'), json('data/raw/regions/names.de.json'));
  const feed = json('test/fixtures/stations-2026-11-28.json');
  const now = new Date(feed.fixture.fetchedAt);
  const stations = normalizeStations(feed, { regions, now });
  const skill = snowSkill(fitSnow(stations, { now, regions }), stations, { now });
  assert.equal(skill.mae_cm, 7.7);
  assert.ok(skill.medianDepth_cm > 15 && skill.medianDepth_cm < 35, `median depth ${skill.medianDepth_cm}`);
  assert.ok(skill.relError > 0.2 && skill.relError < 0.5, `relative error ${skill.relError}`);
  assert.ok(skill.strength > 0.5 && skill.strength < 0.8, `strength ${skill.strength}`);
});

test('snowSkill: without a model or an error figure the surface stays at its faintest', () => {
  assert.deepEqual(snowSkill(null, []), { strength: 0.25, relError: null, medianDepth_cm: null, mae_cm: null });
  const now = new Date('2026-01-10T12:00:00Z');
  const s = (hs_cm, ele_m, x) => ({ id: `s${x}`, name: `s${x}`, hs_cm, ele_m, x, z: 0, time: '2026-01-10T11:00:00Z' });
  const stations = [s(100, 1500, 0), s(140, 1800, 5000), s(60, 1200, 10000)];
  assert.equal(snowSkill({ loo: { mae_cm: null } }, stations, { now }).strength, 0.25);
  assert.equal(snowSkill({ loo: { mae_cm: 200 } }, stations, { now }).strength, 0.25, 'never below the floor');
  const good = snowSkill({ loo: { mae_cm: 10 } }, stations, { now });
  assert.equal(good.medianDepth_cm, 100);
  assert.equal(good.strength, 0.9);
});
