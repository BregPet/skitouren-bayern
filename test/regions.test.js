import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { REGION_IDS, regionIndex, buildRegions, regionAt, DEFAULT_TREELINE_M } from '../src/domain/regions.js';
import { toModel } from '../src/geo/mercator.js';

const raw = resolve(import.meta.dirname, '../data/raw/regions');
const geojson = JSON.parse(readFileSync(resolve(raw, 'DE-BY_micro-regions.geojson'), 'utf8'));
const names = JSON.parse(readFileSync(resolve(raw, 'names.de.json'), 'utf8'));

test('regions: the ten active regions are built in index order', () => {
  const regions = buildRegions(geojson, names);
  assert.deepEqual(regions.map((r) => r.id), [...REGION_IDS]);
  assert.deepEqual(regions.map((r) => r.index), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(regionIndex('DE-BY-30'), 4);
  assert.equal(regionIndex('DE-BY-10'), 0, 'retired region ids map to "none"');
  for (const r of regions) {
    assert.ok(r.name && r.name !== r.id, `${r.id} has a German name`);
    assert.equal(r.treeline_m, DEFAULT_TREELINE_M);
  }
});

test('regions: per-region treeline override', () => {
  const regions = buildRegions(geojson, names, { 'DE-BY-12': { treeline_m: 1800 } });
  assert.equal(regions.find((r) => r.id === 'DE-BY-12').treeline_m, 1800);
});

test('regions: lookup of known points', () => {
  const regions = buildRegions(geojson, names);
  const at = (lon, lat) => regionAt(regions, ...toModel(lon, lat))?.id ?? null;
  assert.equal(at(10.9847, 47.4211), 'DE-BY-30'); // Zugspitze
  assert.equal(at(12.9217, 47.5553), 'DE-BY-60'); // Watzmann
  assert.equal(at(11.8703, 47.6431), 'DE-BY-42'); // Rotwand
  assert.equal(at(11.39, 47.27), null); // Innsbruck, Austria
  assert.equal(at(11.58, 48.14), null); // Munich, outside the box
});
