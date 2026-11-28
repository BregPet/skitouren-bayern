import { test } from 'node:test';
import assert from 'node:assert/strict';
import { declutter, placeLabels, occluded } from '../src/domain/labels.js';

const VIEW = { width: 1000, height: 600 };
/** A 60 x 20 label box with its top-left corner at (x, y). */
const box = (id, x, y, priority, extra = {}) => ({ id, x, y, w: 60, h: 20, priority, ...extra });
const ids = (set) => [...set].sort();

// ---------------------------------------------------------------- declutter

test('declutter returns a Set and keeps every label that has room', () => {
  const out = declutter([box('a', 10, 10, 1), box('b', 200, 10, 2), box('c', 10, 100, 3)], VIEW);
  assert.ok(out instanceof Set);
  assert.deepEqual(ids(out), ['a', 'b', 'c']);
});

test('of two overlapping labels the one with the higher priority stays', () => {
  const out = declutter([box('low', 100, 100, 10), box('high', 130, 105, 20)], VIEW);
  assert.deepEqual(ids(out), ['high']);
});

test('the result does not depend on the order of the candidates', () => {
  const list = [box('a', 100, 100, 5), box('b', 120, 100, 9), box('c', 170, 100, 7), box('d', 400, 300, 1)];
  const forward = declutter(list, VIEW);
  const backward = declutter([...list].reverse(), VIEW);
  assert.deepEqual(ids(forward), ids(backward));
  assert.deepEqual(ids(forward), ['b', 'd']); // c overlaps b (120..180 against 170..230)
});

test('equal priorities are resolved by id, so the choice is stable', () => {
  const list = [box('m', 100, 100, 5), box('k', 110, 100, 5)];
  assert.deepEqual(ids(declutter(list, VIEW)), ['k']);
  assert.deepEqual(ids(declutter([...list].reverse(), VIEW)), ['k']);
});

test('the margin keeps labels apart that do not touch', () => {
  const list = [box('a', 100, 100, 2), box('b', 163, 100, 1)]; // 3 px gap
  assert.deepEqual(ids(declutter(list, { ...VIEW, margin: 0 })), ['a', 'b']);
  assert.deepEqual(ids(declutter(list, { ...VIEW, margin: 4 })), ['a']);
});

test('the cap limits the number of labels to the best ones', () => {
  const list = Array.from({ length: 10 }, (_, i) => box(`p${i}`, 20 + i * 90, 50, i));
  const out = declutter(list, { ...VIEW, max: 3 });
  assert.deepEqual(ids(out), ['p7', 'p8', 'p9']);
});

test('a label shown in the previous pass keeps its place against a slightly better newcomer', () => {
  const list = [box('old', 100, 100, 50), box('new', 120, 100, 54)];
  assert.deepEqual(ids(declutter(list, { ...VIEW, stick: 8 })), ['new']);
  assert.deepEqual(ids(declutter(list, { ...VIEW, stick: 8 }, new Set(['old']))), ['old']);
});

test('the bonus for the previous pass does not protect against a much better label', () => {
  const list = [box('old', 100, 100, 50), box('new', 120, 100, 70)];
  assert.deepEqual(ids(declutter(list, { ...VIEW, stick: 8 }, new Set(['old']))), ['new']);
});

test('labels that leave the viewport are dropped', () => {
  const list = [
    box('inside', 500, 300, 1),
    box('left', -10, 300, 9),
    box('right', 950, 300, 9),
    box('top', 500, -5, 9),
    box('bottom', 500, 590, 9),
    box('far', 5000, 5000, 9),
  ];
  assert.deepEqual(ids(declutter(list, VIEW)), ['inside']);
});

test('an inset reserves screen edges (panels) on top of the viewport test', () => {
  const list = [box('a', 100, 300, 1), box('b', 700, 300, 1)];
  assert.deepEqual(ids(declutter(list, { ...VIEW, inset: { right: 320 } })), ['a']);
  assert.deepEqual(ids(declutter(list, { ...VIEW, inset: { left: 200, top: 0, right: 0, bottom: 0 } })), ['b']);
});

test('blocked rectangles are never covered', () => {
  const list = [box('a', 100, 100, 9), box('b', 300, 100, 1)];
  const out = declutter(list, { ...VIEW, blocked: [{ x: 90, y: 90, w: 40, h: 40 }] });
  assert.deepEqual(ids(out), ['b']);
});

test('the visibility test runs lazily and a failed label leaves its room to others', () => {
  const calls = [];
  const probe = (id, result) => () => {
    calls.push(id);
    return result;
  };
  const list = [
    box('hidden', 100, 100, 30, { test: probe('hidden', false) }),
    box('under', 110, 100, 20, { test: probe('under', true) }),     // overlaps `hidden` only
    box('covered', 400, 100, 5, { test: probe('covered', true) }),  // loses against `winner`
    box('winner', 410, 100, 40),
  ];
  const out = declutter(list, VIEW);
  assert.deepEqual(ids(out), ['under', 'winner']);
  assert.deepEqual(calls, ['hidden', 'under']); // never asked for a label that had no room anyway
});

test('the visibility test is not called once the cap is reached', () => {
  let calls = 0;
  const list = Array.from({ length: 6 }, (_, i) => box(`p${i}`, 20 + i * 90, 50, i, { test: () => (calls++, true) }));
  declutter(list, { ...VIEW, max: 2 });
  assert.equal(calls, 2);
});

test('candidates with a broken box are skipped, not thrown on', () => {
  const list = [box('ok', 100, 100, 1), box('nan', NaN, 100, 9), { id: 'empty' }, null, box('zero', 300, 300, 2, { w: 0 })];
  assert.deepEqual(ids(declutter(list, VIEW)), ['ok']);
  assert.deepEqual(ids(declutter(null, VIEW)), []);
});

test('no two accepted labels overlap in a crowded field, and the pass is fast', () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const list = Array.from({ length: 2000 }, (_, i) => ({
    id: i, x: rand() * 1400 - 200, y: rand() * 1000 - 200, w: 40 + rand() * 70, h: 16 + rand() * 14, priority: rand() * 100,
  }));
  const view = { width: 1000, height: 600, margin: 3, max: 500 };
  const t0 = performance.now();
  const out = declutter(list, view);
  const ms = performance.now() - t0;
  const kept = list.filter((c) => out.has(c.id));
  assert.ok(kept.length > 40, `kept ${kept.length}`);
  for (let a = 0; a < kept.length; a++) {
    for (let b = a + 1; b < kept.length; b++) {
      const p = kept[a], q = kept[b];
      const apart = p.x + p.w + 3 <= q.x || q.x + q.w + 3 <= p.x || p.y + p.h + 3 <= q.y || q.y + q.h + 3 <= p.y;
      assert.ok(apart, `${p.id} overlaps ${q.id}`);
    }
  }
  // greedy: nothing that was left out would still fit
  const best = [...list].sort((a, b) => b.priority - a.priority)[0];
  const inside = best.x >= 0 && best.y >= 0 && best.x + best.w <= 1000 && best.y + best.h <= 600;
  if (inside) assert.ok(out.has(best.id));
  assert.ok(ms < 50, `declutter of 2000 candidates took ${ms.toFixed(1)} ms`);
});

// ---------------------------------------------------------------- occluded

const flat = () => 1000;
/** A wall 600 m high and 200 m thick across the x axis at x = 2000..2200, on ground at 1000 m. */
const wall = (x) => (x >= 2000 && x <= 2200 ? 1600 : 1000);

test('nothing hides a point on open ground', () => {
  assert.equal(occluded(flat, [0, 1000, 0], [5000, 3000, 0]), false);
});

test('a ridge between the point and the eye hides the point', () => {
  assert.equal(occluded(wall, [0, 1000, 0], [6000, 1300, 0]), true);
});

test('an eye high above looks over the ridge', () => {
  assert.equal(occluded(wall, [0, 1000, 0], [6000, 9000, 0]), false);
});

test('the point on the ridge itself is not hidden by its own ground', () => {
  assert.equal(occluded(wall, [2100, 1600, 0], [6000, 2500, 0]), false);
  // a steep summit: the ground right next to the point is lower, the ray starts above it
  const cone = (x, z) => 2000 - Math.hypot(x, z);
  assert.equal(occluded(cone, [0, 2000, 0], [3000, 2500, 3000]), false);
});

test('heights are compared in world units: the exaggeration scales the terrain', () => {
  const eye = [6000, 2100, 0];
  // true ridge top 1600 m: the ray from (0, 1000) to (6000, 2100) passes x = 2100 at 1385 m
  assert.equal(occluded(wall, [0, 1000, 0], eye, { exaggeration: 1 }), true);
  // a low wall is below the ray, but 1.5x exaggeration lifts it (and the point) into the way
  const low = (x) => (x >= 2000 && x <= 2200 ? 1250 : 800);
  assert.equal(occluded(low, [0, 800, 0], [6000, 2300, 0], { exaggeration: 1 }), false);
  assert.equal(occluded(low, [0, 1200, 0], [6000, 2300, 0], { exaggeration: 1.5 }), true);
});

test('terrain beyond the range or outside the grid does not hide anything', () => {
  assert.equal(occluded(wall, [0, 1000, 0], [60000, 4000, 0], { range: 1500 }), false);
  const edge = (x) => (x > 1000 ? NaN : 1000);
  assert.equal(occluded(edge, [0, 1000, 0], [6000, 1300, 0]), false);
  assert.equal(occluded(() => NaN, [0, 1000, 0], [6000, 1300, 0]), false);
});

test('a thin ridge is not stepped over on a long shallow ray', () => {
  const thin = (x) => (x >= 7000 && x <= 7090 ? 2500 : 1000);
  assert.equal(occluded(thin, [0, 1000, 0], [40000, 3000, 0], { range: 20000 }), true);
});

// ---------------------------------------------------------------- placeLabels (alternative places)

test('placeLabels returns the box of every accepted label', () => {
  const out = placeLabels([box('a', 10, 10, 1), box('b', 30, 15, 2)], VIEW);
  assert.ok(out instanceof Map);
  assert.deepEqual([...out.keys()], ['b']);
  assert.deepEqual(out.get('b'), { x: 30, y: 15, w: 60, h: 20, slot: 0 });
});

test('a label whose place is taken moves to an alternative', () => {
  const list = [
    box('high', 100, 100, 9),
    box('low', 120, 100, 1, { alt: [{ x: 130, y: 104 }, { x: 170, y: 100 }, { x: 120, y: 130, w: 80, h: 12 }] }),
  ];
  const out = placeLabels(list, VIEW);
  assert.deepEqual(out.get('low'), { x: 170, y: 100, w: 60, h: 20, slot: 2 }); // slot 1 still overlaps
  assert.deepEqual(ids(declutter(list, VIEW)), ['high', 'low']);
  // with every place taken the label is dropped
  const blocked = placeLabels(list, { ...VIEW, blocked: [{ x: 165, y: 95, w: 100, h: 60 }] });
  assert.equal(blocked.has('low'), false);
});

test('an alternative also saves a label whose own place lies outside the viewport', () => {
  const out = placeLabels([box('edge', 970, 300, 1, { alt: [{ x: 900, y: 300 }] })], VIEW);
  assert.equal(out.get('edge').slot, 1);
});

test('a label keeps the place it had in the previous pass while that place is free', () => {
  const list = [box('a', 100, 100, 1, { alt: [{ x: 200, y: 100 }, { x: 300, y: 100 }] })];
  assert.equal(placeLabels(list, VIEW).get('a').slot, 0);
  const prev = new Map([['a', { slot: 2 }]]);
  assert.equal(placeLabels(list, VIEW, prev).get('a').slot, 2);
  // ... and falls back to the normal order when it is not
  const taken = placeLabels(list, { ...VIEW, blocked: [{ x: 290, y: 90, w: 80, h: 40 }] }, prev);
  assert.equal(taken.get('a').slot, 0);
});

test('the visibility test of a label with alternatives runs once', () => {
  let calls = 0;
  const list = [box('top', 100, 100, 9), box('a', 110, 100, 1, { alt: [{ x: 300, y: 100 }], test: () => (calls++, false) })];
  assert.equal(placeLabels(list, VIEW).has('a'), false);
  assert.equal(calls, 1);
});

test('a growing step reaches a distant range with few samples', () => {
  let calls = 0;
  const far = (x) => (calls++, x >= 30000 && x <= 31500 ? 3000 : 1000); // a range 30 km away, 1.5 km thick
  assert.equal(occluded(far, [0, 1000, 0], [60000, 1500, 0], { range: 45000, grow: 0.03 }), true);
  assert.ok(calls < 140, `${calls} samples`);
  // the default range would have stopped long before
  assert.equal(occluded(far, [0, 1000, 0], [60000, 1500, 0]), false);
  // near the point the spacing is still the plain step
  const thin = (x) => (x >= 500 && x <= 590 ? 2500 : 1000);
  assert.equal(occluded(thin, [0, 1000, 0], [60000, 1500, 0], { range: 45000, grow: 0.03 }), true);
});

test('with a growing step a slope right in front of the eye still hides a far point', () => {
  let calls = 0;
  const near = (x) => (calls++, x >= 59400 && x <= 59520 ? 3000 : 1000); // 120 m thick, 500 m before the eye
  assert.equal(occluded(near, [0, 1000, 0], [60000, 1500, 0], { range: Infinity, grow: 0.03 }), true);
  assert.ok(calls < 260, `${calls} samples`);
  // open ground: the whole ray is walked with a bounded number of samples
  calls = 0;
  assert.equal(occluded((x) => (calls++, 1000), [0, 1000, 0], [200000, 9000, 0], { range: Infinity, grow: 0.03 }), false);
  assert.ok(calls < 320, `${calls} samples`);
});
