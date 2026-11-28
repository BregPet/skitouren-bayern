import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toLonLat, toModel } from '../src/geo/mercator.js';
import {
  stitchRelation, lineLength, networkLength, connectedGroups, waysFromOverpass, tourCandidates,
  lineIndex, overlapShare, GAP_MAX_M,
} from '../src/domain/stitch.js';
import { parseEle, peakPrio, bakePeaks } from '../scripts/bake/peaks.mjs';

// --- helpers -------------------------------------------------------------------------------------

/** Nodes from `{ id: [east_m, north_m] }`, offsets from the model origin (true metres within 0.1 % here). */
function nodes(spec) {
  const out = {};
  for (const [id, [east, north]] of Object.entries(spec)) {
    const [lon, lat] = toLonLat(east, -north);
    out[id] = { id: Number(id), lon, lat };
  }
  return out;
}
const way = (id, ids, P) => ({ id, nodes: ids.map((n) => P[n]) });
const reversed = (w) => ({ id: w.id, nodes: w.nodes.slice().reverse() });
const coords = (ids, P) => ids.map((n) => [P[n].lon, P[n].lat]);
const near = (actual, expected, rel = 0.002) =>
  assert.ok(Math.abs(actual - expected) <= Math.max(0.5, expected * rel), `${actual} is not within ${rel * 100} % of ${expected}`);
/** The line is the given node sequence, in either direction. */
function sameLine(line, ids, P) {
  const forward = coords(ids, P);
  const first = line[0];
  assert.deepEqual(line, first[0] === forward[0][0] && first[1] === forward[0][1] ? forward : forward.slice().reverse());
}
/** Independent reference: great-circle length on the mean sphere. */
function haversine(line) {
  const R = 6371008.8, d2r = Math.PI / 180;
  let sum = 0;
  for (let i = 1; i < line.length; i++) {
    const [lon1, lat1] = line[i - 1], [lon2, lat2] = line[i];
    const a = Math.sin(((lat2 - lat1) * d2r) / 2) ** 2
      + Math.cos(lat1 * d2r) * Math.cos(lat2 * d2r) * Math.sin(((lon2 - lon1) * d2r) / 2) ** 2;
    sum += 2 * R * Math.asin(Math.sqrt(a));
  }
  return sum;
}

// A route of four ways, 3,000 m in total, running north with one bend.
const CHAIN = nodes({
  1: [0, 0], 2: [0, 250], 3: [0, 500], 4: [0, 750],
  5: [0, 1000], 6: [0, 1250], 7: [0, 1500],
  8: [250, 1500], 9: [500, 1500], 10: [750, 1500],
  11: [750, 1750], 12: [750, 2000], 13: [750, 2250],
});
const CHAIN_IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
const chainWays = () => [
  way(101, [1, 2, 3, 4], CHAIN), way(102, [4, 5, 6, 7], CHAIN),
  way(103, [7, 8, 9, 10], CHAIN), way(104, [10, 11, 12, 13], CHAIN),
];

// --- degenerate inputs ---------------------------------------------------------------------------

test('stitch: empty input gives an empty result', () => {
  const empty = { line: [], variants: [], gaps: [], fragments: 0, length_m: 0 };
  assert.deepEqual(stitchRelation([]), empty);
  assert.deepEqual(stitchRelation([{ id: 1, nodes: [] }]), empty);
  assert.deepEqual(stitchRelation([{ id: 1, nodes: [{ id: 5, lon: 11.5, lat: 47.5 }] }]), empty);
  assert.deepEqual(stitchRelation(undefined), empty);
});

test('stitch: a single way is returned as the line', () => {
  const P = nodes({ 1: [0, 0], 2: [300, 0], 3: [600, 0], 4: [600, 400] });
  const result = stitchRelation([way(1, [1, 2, 3, 4], P)]);
  sameLine(result.line, [1, 2, 3, 4], P);
  near(result.length_m, 1000);
  assert.deepEqual(result.variants, []);
  assert.deepEqual(result.gaps, []);
  assert.equal(result.fragments, 0);
});

test('stitch: nodes without usable coordinates and repeated nodes are ignored', () => {
  const P = nodes({ 1: [0, 0], 2: [300, 0], 3: [600, 0] });
  const result = stitchRelation([{ id: 1, nodes: [P[1], P[1], { id: 9, lon: NaN, lat: 47.5 }, P[2], null, P[3]] }]);
  sameLine(result.line, [1, 2, 3], P);
  near(result.length_m, 600);
});

// --- order and direction -------------------------------------------------------------------------

test('stitch: ways in shuffled order and mixed direction form one line', () => {
  const [a, b, c, d] = chainWays();
  const result = stitchRelation([reversed(c), a, reversed(d), b]);
  sameLine(result.line, CHAIN_IDS, CHAIN);
  assert.equal(result.line.length, 13, 'shared end nodes appear once');
  near(result.length_m, 3000);
  assert.deepEqual(result.variants, []);
  assert.deepEqual(result.gaps, []);
  assert.equal(result.fragments, 0);
});

test('stitch: the result does not depend on the order or direction of the input', () => {
  const [a, b, c, d] = chainWays();
  const reference = stitchRelation([a, b, c, d]);
  assert.deepEqual(stitchRelation([d, reversed(b), c, reversed(a)]), reference);
  assert.deepEqual(stitchRelation([reversed(c), reversed(d), reversed(a), reversed(b)]), reference);
});

test('stitch: without elevations the line starts at its northern end', () => {
  const result = stitchRelation(chainWays());
  assert.deepEqual(result.line[0], [CHAIN[13].lon, CHAIN[13].lat]);
  assert.deepEqual(result.line.at(-1), [CHAIN[1].lon, CHAIN[1].lat]);
});

test('stitch: with eleAt the line runs from the lowest end to the highest point', () => {
  const north = (lon, lat) => 800 + (lat - CHAIN[1].lat) * 50000; // rises to the north
  const south = (lon, lat) => 2000 - (lat - CHAIN[1].lat) * 50000; // rises to the south
  const [a, b, c, d] = chainWays();
  assert.deepEqual(stitchRelation([c, reversed(a), d, b], { eleAt: north }).line, coords(CHAIN_IDS, CHAIN));
  assert.deepEqual(stitchRelation([c, reversed(a), d, b], { eleAt: south }).line, coords(CHAIN_IDS.slice().reverse(), CHAIN));
});

test('stitch: a way listed twice or a doubled stretch counts once', () => {
  const [a, b, c, d] = chainWays();
  const overlap = way(105, [6, 7, 8], CHAIN); // the same nodes as parts of ways 102 and 103
  const result = stitchRelation([a, b, c, d, reversed(b), overlap]);
  near(result.length_m, 3000);
  assert.deepEqual(result.variants, []);
});

// --- gaps and fragments --------------------------------------------------------------------------

test('stitch: a 50 m gap is bridged and flagged, a 200 m gap leaves a fragment', () => {
  const P = nodes({
    1: [0, 0], 2: [0, 500], 3: [0, 1000], // 1,000 m
    4: [0, 1050], 5: [0, 1450], 6: [0, 1850], // 50 m further on, 800 m long
    7: [0, 2050], 8: [0, 2350], // 200 m further on, 300 m long
  });
  const result = stitchRelation([way(3, [7, 8], P), way(2, [6, 5, 4], P), way(1, [1, 2, 3], P)]);
  sameLine(result.line, [1, 2, 3, 4, 5, 6], P);
  near(result.length_m, 1850);
  assert.equal(result.fragments, 1);
  assert.equal(result.gaps.length, 1);
  const [gap] = result.gaps;
  near(gap.length_m, 50);
  assert.equal(gap.onLine, true);
  assert.deepEqual([gap.from, gap.to].sort(), [[P[3].lon, P[3].lat], [P[4].lon, P[4].lat]].sort());
  assert.deepEqual(result.variants, []);
});

test('stitch: the gap limit is 80 m of true ground distance', () => {
  assert.equal(GAP_MAX_M, 80);
  const build = (gap) => {
    const P = nodes({ 1: [0, 0], 2: [600, 0], 3: [600 + gap, 0], 4: [1200 + gap, 0] });
    return stitchRelation([way(1, [1, 2], P), way(2, [3, 4], P)]);
  };
  const bridged = build(79);
  assert.equal(bridged.fragments, 0);
  assert.equal(bridged.gaps.length, 1);
  near(bridged.length_m, 1279);
  const apart = build(81);
  assert.equal(apart.fragments, 1);
  assert.deepEqual(apart.gaps, []);
  near(apart.length_m, 600);
});

test('stitch: the largest component is the longest one, not the one with the most nodes', () => {
  const P = nodes({
    1: [0, 0], 2: [0, 1500], // long, two nodes
    3: [500, 0], 4: [500, 50], 5: [500, 100], 6: [500, 150], 7: [500, 200], // short, five nodes
    8: [2000, 0], 9: [2000, 100],
  });
  const result = stitchRelation([way(2, [3, 4, 5, 6, 7], P), way(1, [1, 2], P), way(3, [8, 9], P)]);
  sameLine(result.line, [1, 2], P);
  assert.equal(result.fragments, 2);
  assert.deepEqual(result.gaps, [], 'gaps list only bridges inside the kept component');
});

test('stitch: an end close to the middle of another way is bridged to its nearest node', () => {
  // The side way stops 20 m short of the main way and shares no node with it.
  const P = nodes({ 1: [0, 0], 2: [0, 700], 3: [0, 1400], 4: [20, 700], 5: [400, 700] });
  const result = stitchRelation([way(1, [1, 2, 3], P), way(2, [5, 4], P)]);
  assert.equal(result.fragments, 0);
  assert.equal(result.gaps.length, 1);
  near(result.gaps[0].length_m, 20);
  assert.equal(result.gaps[0].onLine, false);
  sameLine(result.line, [1, 2, 3], P);
  assert.deepEqual(result.variants, [coords([2, 4, 5], P)]);
});

test('stitch: two loose ends are joined directly even when a node behind one of them is a little closer', () => {
  // The second way starts 25 m beyond the first and hooks back, so its second node is only 16 m away.
  const P = nodes({ 1: [0, 0], 2: [0, 500], 3: [0, 525], 4: [12, 510], 5: [300, 800] });
  const result = stitchRelation([way(1, [1, 2], P), way(2, [3, 4, 5], P)]);
  sameLine(result.line, [1, 2, 3, 4, 5], P);
  assert.deepEqual(result.variants, [], 'no stub is left behind');
  near(result.gaps[0].length_m, 25);
});

// --- junctions and variants ----------------------------------------------------------------------

// Main way 2,000 m to the north; a 300 m side branch leaves it at an interior node (id 3).
const TEE = nodes({ 1: [0, 0], 2: [0, 500], 3: [0, 1000], 4: [0, 1500], 5: [0, 2000], 6: [150, 1000], 7: [300, 1000] });
const teeWays = () => [way(1, [1, 2, 3, 4, 5], TEE), way(2, [7, 6, 3], TEE)];

test('stitch: a T-junction splits the way and the side branch becomes a variant', () => {
  const result = stitchRelation(teeWays());
  sameLine(result.line, [1, 2, 3, 4, 5], TEE);
  near(result.length_m, 2000);
  assert.deepEqual(result.variants, [coords([3, 6, 7], TEE)], 'the variant starts where it leaves the line');
  near(lineLength(result.variants[0]), 300);
  assert.equal(result.fragments, 0);
  assert.deepEqual(result.gaps, []);
});

test('stitch: variants and gaps come out the same for every order and direction of the input', () => {
  // A side branch leaves the main way 1,200 m up; a third way starts 40 m beyond the tip of the branch.
  const P = nodes({
    1: [0, 0], 2: [0, 500], 3: [0, 1200], 4: [0, 1500], 5: [0, 2000],
    6: [150, 1200], 7: [300, 1200],
    8: [340, 1200], 9: [340, 1600], 10: [900, 1600],
  });
  const main = way(1, [1, 2, 3, 4, 5], P), side = way(2, [7, 6, 3], P), extra = way(3, [8, 9, 10], P);
  const reference = stitchRelation([main, side, extra]);
  sameLine(reference.line, [1, 2, 3, 6, 7, 8, 9, 10], P);
  near(reference.length_m, 2500);
  assert.equal(reference.gaps.length, 1);
  assert.equal(reference.gaps[0].onLine, true, 'the longest line runs over the bridge');
  assert.deepEqual(reference.variants, [coords([3, 4, 5], P)]);
  assert.deepEqual(stitchRelation([reversed(extra), side, reversed(main)]), reference);
  assert.deepEqual(stitchRelation([reversed(side), extra, main]), reference);
});

test('stitch: with eleAt the main line can leave the longest way at a junction', () => {
  // Lowest end is the tip of the side branch, highest point the northern end of the main way.
  const ele = new Map([[1, 950], [2, 1000], [3, 1100], [4, 1400], [5, 1700], [6, 1000], [7, 900]]);
  const byId = new Map(Object.values(TEE).map((n) => [`${n.lon},${n.lat}`, ele.get(n.id)]));
  const result = stitchRelation(teeWays(), { eleAt: (lon, lat) => byId.get(`${lon},${lat}`) });
  assert.deepEqual(result.line, coords([7, 6, 3, 4, 5], TEE));
  near(result.length_m, 1300);
  assert.deepEqual(result.variants, [coords([3, 2, 1], TEE)]);
});

test('stitch: with eleAt the line ends at the highest node even if the way goes on', () => {
  const ele = new Map([[1, 900], [2, 1100], [3, 1300], [4, 1600], [5, 1450], [6, 1250], [7, 1200]]);
  const byId = new Map(Object.values(TEE).map((n) => [`${n.lon},${n.lat}`, ele.get(n.id)]));
  const result = stitchRelation(teeWays(), { eleAt: (lon, lat) => byId.get(`${lon},${lat}`) });
  assert.deepEqual(result.line, coords([1, 2, 3, 4], TEE));
  near(result.length_m, 1500);
  assert.deepEqual(result.variants, [coords([3, 6, 7], TEE), coords([4, 5], TEE)], 'variants in the order they leave the line');
});

test('stitch: eleAt values that are not finite fall back to the longest line', () => {
  const result = stitchRelation(teeWays(), { eleAt: () => NaN });
  sameLine(result.line, [1, 2, 3, 4, 5], TEE);
  assert.equal(result.variants.length, 1);
});

test('stitch: two ways between the same junctions give the shorter one as line, the other as variant', () => {
  const P = nodes({
    1: [0, 0], 2: [0, 500], 3: [0, 1000], 4: [0, 1500], 5: [0, 2000],
    6: [300, 750], 7: [300, 1250], // detour between nodes 2 and 4
  });
  const result = stitchRelation([way(1, [1, 2], P), way(2, [2, 3, 4], P), way(3, [4, 7, 6, 2], P), way(4, [4, 5], P)]);
  sameLine(result.line, [1, 2, 3, 4, 5], P);
  near(result.length_m, 2000);
  assert.equal(result.variants.length, 1);
  const variant = result.variants[0];
  assert.ok([coords([2, 6, 7, 4], P), coords([4, 7, 6, 2], P)].some((v) => JSON.stringify(v) === JSON.stringify(variant)));
  near(lineLength(variant), 2 * Math.hypot(300, 250) + 500);
});

// --- loops ---------------------------------------------------------------------------------------

const RING = nodes({ 1: [0, 0], 2: [400, 0], 3: [400, 300], 4: [0, 300] });

test('stitch: a closed loop comes back to its first point', () => {
  for (const ways of [
    [way(1, [1, 2, 3, 4, 1], RING)],
    [way(1, [3, 2, 1], RING), way(2, [3, 4, 1], RING)],
    [way(1, [4, 1, 2], RING), way(2, [2, 3], RING), way(3, [4, 3], RING)],
  ]) {
    const result = stitchRelation(ways);
    assert.equal(result.line.length, 5);
    assert.deepEqual(result.line[0], result.line.at(-1), 'closed');
    assert.equal(new Set(result.line.map(String)).size, 4, 'every node once');
    near(result.length_m, 1400);
    assert.deepEqual(result.variants, []);
    assert.equal(result.fragments, 0);
  }
});

test('stitch: a closed loop is the same line for every way layout', () => {
  const a = stitchRelation([way(1, [1, 2, 3, 4, 1], RING)]);
  const b = stitchRelation([way(1, [3, 2, 1], RING), way(2, [3, 4, 1], RING)]);
  assert.deepEqual(a, b);
  assert.deepEqual(a.line, coords([3, 2, 1, 4, 3], RING), 'starts at the northernmost node (eastern one of two) and runs clockwise');
});

test('stitch: with eleAt a loop is cut into the way up and a variant', () => {
  const ele = new Map([[1, 900], [2, 1000], [3, 1500], [4, 1200]]);
  const byId = new Map(Object.values(RING).map((n) => [`${n.lon},${n.lat}`, ele.get(n.id)]));
  const result = stitchRelation([way(1, [1, 2, 3, 4, 1], RING)], { eleAt: (lon, lat) => byId.get(`${lon},${lat}`) });
  // Both ways round are 700 m; the line still starts at the lowest node and ends at the highest.
  assert.deepEqual(result.line[0], [RING[1].lon, RING[1].lat]);
  assert.deepEqual(result.line.at(-1), [RING[3].lon, RING[3].lat]);
  near(result.length_m, 700);
  assert.equal(result.variants.length, 1);
  near(lineLength(result.variants[0]), 700);
});

test('stitch: a loop at the end of a stem gives the far side of the loop as line end', () => {
  // Stem 500 m, then a loop whose eastern half (566 m) is shorter than the western half (721 m).
  const P = nodes({ 1: [0, 0], 2: [0, 500], 3: [200, 700], 4: [0, 900], 5: [-300, 700] });
  const result = stitchRelation([way(1, [1, 2], P), way(2, [2, 3, 4, 5, 2], P)]);
  sameLine(result.line, [1, 2, 3, 4], P);
  near(result.length_m, 500 + 2 * Math.hypot(200, 200));
  assert.equal(result.variants.length, 1);
  near(lineLength(result.variants[0]), 2 * Math.hypot(300, 200));
});

// --- lengths -------------------------------------------------------------------------------------

test('stitch: lengths are true metres', () => {
  // Far from the model origin latitude, where model metres and true metres differ most.
  const northSouth = [[12.9, 47.25], [12.9, 47.30]];
  const eastWest = [[10.0, 47.88], [10.1, 47.88]];
  for (const line of [northSouth, eastWest]) {
    const expected = haversine(line);
    assert.ok(Math.abs(lineLength(line) - expected) / expected < 0.003, `${lineLength(line)} vs ${expected}`);
    const result = stitchRelation([{ id: 1, nodes: line.map(([lon, lat], i) => ({ id: i + 1, lon, lat })) }]);
    assert.equal(result.length_m, lineLength(line));
  }
  assert.equal(lineLength([]), 0);
  assert.equal(lineLength([[11, 47.5]]), 0);
});

// --- Overpass input ------------------------------------------------------------------------------

test('stitch: waysFromOverpass pairs node ids with geometry', () => {
  const elements = [
    { type: 'relation', id: 9, members: [] },
    { type: 'way', id: 7, nodes: [1, 2, 3], geometry: [{ lat: 47.5, lon: 11.5 }, { lat: 47.51, lon: 11.5 }, { lat: 47.52, lon: 11.51 }], tags: {} },
    { type: 'way', id: 8, nodes: [3, 4], geometry: [{ lat: 47.52, lon: 11.51 }, null] },
    { type: 'way', id: 6, nodes: [5, 6] },
  ];
  assert.deepEqual(waysFromOverpass(elements), [
    { id: 7, nodes: [{ id: 1, lon: 11.5, lat: 47.5 }, { id: 2, lon: 11.5, lat: 47.51 }, { id: 3, lon: 11.51, lat: 47.52 }] },
    { id: 8, nodes: [{ id: 3, lon: 11.51, lat: 47.52 }] },
  ]);
});

// --- member roles --------------------------------------------------------------------------------

test('stitch: ways with a variant role stay off the main line', () => {
  // A stem, then two ways up to the same top: the direct one is marked as a shortcut.
  const P = nodes({ 1: [0, 0], 2: [0, 600], 3: [300, 900], 4: [300, 1300], 5: [0, 1600], 6: [0, 2000] });
  const ways = [way(1, [1, 2], P), way(2, [2, 3, 4, 5], P), way(3, [5, 6], P), { ...way(4, [2, 5], P), role: 'shortcut' }];
  const plain = stitchRelation(ways.map(({ role, ...w }) => w));
  sameLine(plain.line, [1, 2, 5, 6], P);
  const result = stitchRelation(ways);
  sameLine(result.line, [1, 2, 3, 4, 5, 6], P);
  assert.equal(result.variants.length, 1);
  near(lineLength(result.variants[0]), 1000);
  for (const role of ['variant', 'alternative', 'alternate']) {
    sameLine(stitchRelation([...ways.slice(0, 3), { ...ways[3], role }]).line, [1, 2, 3, 4, 5, 6], P);
  }
  sameLine(stitchRelation([...ways.slice(0, 3), { ...ways[3], role: 'link' }]).line, [1, 2, 5, 6], P);
});

test('stitch: a route made of variant ways only still gets a line', () => {
  const P = nodes({ 1: [0, 0], 2: [0, 600], 3: [0, 1200] });
  const result = stitchRelation([{ ...way(1, [1, 2], P), role: 'variant' }, { ...way(2, [2, 3], P), role: 'variant' }]);
  sameLine(result.line, [1, 2, 3], P);
  assert.deepEqual(result.variants, []);
});

// --- options and helpers -------------------------------------------------------------------------

test('stitch: maxGap_m widens the bridge limit', () => {
  const P = nodes({ 1: [0, 0], 2: [600, 0], 3: [750, 0], 4: [1350, 0] });
  const ways = [way(1, [1, 2], P), way(2, [3, 4], P)];
  assert.equal(stitchRelation(ways).fragments, 1);
  const wide = stitchRelation(ways, { maxGap_m: 200 });
  assert.equal(wide.fragments, 0);
  near(wide.gaps[0].length_m, 150);
  near(wide.length_m, 1350);
});

test('stitch: a way with a single node is not a fragment', () => {
  const P = nodes({ 1: [0, 0], 2: [600, 0], 3: [5000, 0] });
  const result = stitchRelation([way(1, [1, 2], P), way(2, [3], P), way(3, [3, 3], P)]);
  assert.equal(result.fragments, 0);
  near(result.length_m, 600);
});

test('stitch: networkLength counts every stretch once', () => {
  const [a, b, c, d] = chainWays();
  near(networkLength([a, b, c, d]), 3000);
  near(networkLength([a, b, c, d, reversed(b), way(105, [6, 7, 8], CHAIN)]), 3000);
  near(networkLength(teeWays()), 2300);
  assert.equal(networkLength([]), 0);
});

test('stitch: connectedGroups splits ways into pieces that hang together', () => {
  const P = nodes({
    1: [0, 0], 2: [0, 500], 3: [0, 1000], // two ways sharing node 2
    4: [0, 1060], 5: [0, 1400], // 60 m beyond node 3
    6: [3000, 0], 7: [3000, 2000], // far away, the longest piece
    8: [3300, 0], 9: [3300, 300], // 300 m from the long piece
  });
  const ways = [way(1, [1, 2], P), way(2, [3, 2], P), way(3, [4, 5], P), way(4, [6, 7], P), way(5, [8, 9], P)];
  const ids = (groups) => groups.map((group) => group.map((w) => w.id));
  assert.deepEqual(ids(connectedGroups(ways)), [[4], [1, 2, 3], [5]], 'longest group first');
  assert.deepEqual(ids(connectedGroups(ways, { maxGap_m: 50 })), [[4], [1, 2], [3], [5]]);
  assert.deepEqual(ids(connectedGroups(ways, { maxGap_m: 400 })), [[4, 5], [1, 2, 3]]);
  assert.equal(connectedGroups(ways)[1][0], ways[0], 'the input objects are passed through');
  assert.deepEqual(connectedGroups([]), []);
});

test('stitch: overlapShare measures how much of a line runs along another', () => {
  const P = nodes({
    1: [0, 0], 2: [0, 1000], 3: [0, 2000], 4: [1000, 2000],
    11: [10, 0], 12: [10, 1000], 13: [-500, 1500], // 10 m beside the first kilometre, then away
    21: [200, 0], 22: [200, 1900], // parallel, 200 m off, ends 100 m short of the last leg
  });
  const a = coords([1, 2, 3, 4], P); // 3,000 m
  const b = coords([11, 12, 13], P); // 1,000 m alongside + 707 m leaving
  const share = overlapShare(a, [b]);
  assert.ok(Math.abs(share - 1000 / 3000) < 0.03, `a in b: ${share}`);
  const back = overlapShare(b, [a]);
  assert.ok(Math.abs(back - 1000 / 1707) < 0.04, `b in a: ${back}`);
  assert.equal(overlapShare(a, [a]), 1);
  assert.equal(overlapShare(a, [coords([21, 22], P)]), 0);
  assert.ok(overlapShare(a, [coords([21, 22], P)], 250) > 0.6, 'tolerance is a parameter');
  assert.equal(overlapShare(a, lineIndex([b])), share, 'a prepared index gives the same answer');
  assert.equal(overlapShare([], [a]), 0);
  assert.equal(overlapShare(a, []), 0);
});

// --- candidates ----------------------------------------------------------------------------------

/** Overpass way element from node ids and metre offsets. */
function osmWay(id, ids, P, tags = {}) {
  return { type: 'way', id, nodes: ids.map((n) => P[n].id), geometry: ids.map((n) => ({ lat: P[n].lat, lon: P[n].lon })), tags };
}

test('candidates: relations, same-name way groups and unnamed clusters', () => {
  const P = nodes({
    1: [0, 0], 2: [0, 800], 3: [0, 1600], 4: [300, 1600], // relation 500 with child relation 501
    10: [5000, 0], 11: [5000, 700], 12: [5000, 1400], // "Skitour A", two touching ways
    13: [20000, 0], 14: [20000, 900], // "Skitour A" again, 15 km away
    20: [9000, 0], 21: [9000, 400], 22: [9000, 800], // two unnamed ways that touch
    23: [12000, 0], 24: [12000, 500], // a lone unnamed way
  });
  const skitour = { 'piste:type': 'skitour' };
  const relationsExport = { elements: [
    { type: 'relation', id: 500, tags: { name: ' Parent Tour ', 'piste:type': 'skitour', 'piste:difficulty': 'easy' },
      members: [{ type: 'way', ref: 1, role: '' }, { type: 'relation', ref: 501, role: '' }, { type: 'way', ref: 3, role: 'variant' }, { type: 'node', ref: 99, role: 'start' }, { type: 'way', ref: 777, role: '' }] },
    { type: 'relation', id: 501, tags: { 'piste:type': 'skitour' }, members: [{ type: 'way', ref: 2, role: '' }] },
    osmWay(1, [1, 2], P, { highway: 'track' }), osmWay(2, [2, 3], P, skitour), osmWay(3, [3, 4], P, skitour),
  ] };
  const waysExport = { elements: [
    osmWay(2, [2, 3], P, skitour), osmWay(3, [3, 4], P, skitour),
    osmWay(31, [11, 12], P, { ...skitour, name: 'Skitour A', 'piste:difficulty': 'easy' }),
    osmWay(30, [10, 11], P, { ...skitour, name: 'Skitour  A ', 'piste:difficulty': 'advanced' }),
    osmWay(32, [13, 14], P, { ...skitour, name: 'skitour a' }),
    osmWay(41, [21, 22], P, skitour), osmWay(40, [20, 21], P, skitour), osmWay(42, [23, 24], P, skitour),
  ] };
  const candidates = tourCandidates(relationsExport, waysExport);
  assert.deepEqual(candidates.map((c) => c.id), ['osm:r500', 'osm:r501', 'osm:w30', 'osm:w32', 'osm:w40', 'osm:w42']);

  const [parent, child, groupA, farA, cluster, lone] = candidates;
  assert.equal(parent.kind, 'relation');
  assert.equal(parent.name, 'Parent Tour');
  assert.equal(parent.tags['piste:difficulty'], 'easy');
  assert.deepEqual(parent.ways.map((w) => [w.id, w.role ?? '']), [[1, ''], [2, ''], [3, 'variant']], 'ways of a member relation are included');
  assert.equal(parent.missingWays, 1, 'member way 777 is not in the export');
  assert.deepEqual(parent.childOf, []);
  assert.equal(child.name, null);
  assert.deepEqual(child.childOf, ['osm:r500']);
  near(stitchRelation(parent.ways).length_m, 1600);

  assert.equal(groupA.kind, 'ways');
  assert.equal(groupA.name, 'Skitour A');
  assert.deepEqual(groupA.ways.map((w) => w.id), [30, 31]);
  assert.deepEqual(groupA.elements.map((e) => e.id), [30, 31]);
  assert.equal(groupA.tags['piste:difficulty'], 'advanced', 'the hardest grade of the group');
  assert.deepEqual(farA.ways.map((w) => w.id), [32], 'the same name far away is a candidate of its own');
  assert.equal(cluster.name, null);
  assert.deepEqual(cluster.ways.map((w) => w.id), [40, 41]);
  assert.deepEqual(lone.ways.map((w) => w.id), [42]);
  assert.deepEqual(tourCandidates({ elements: [] }, { elements: [] }), []);
});

// --- real data -----------------------------------------------------------------------------------

// Relation 2667740 "Spitzingsee - Rotwand" with its 14 member ways, cut from the export of 2026-11-28.
const ROTWAND = JSON.parse(readFileSync(new URL('./fixtures/osm-relation-2667740.json', import.meta.url), 'utf8'));
const ROTWAND_PEAK = [11.9344203, 47.6502104]; // OSM node 26864487, 1,884 m
const SPITZINGSEE = [11.8859, 47.6601]; // the car park end of the route

test('real relation: Spitzingsee - Rotwand stitches into one clean line', () => {
  const [candidate, ...rest] = tourCandidates(ROTWAND, { elements: [] });
  assert.equal(rest.length, 0);
  assert.equal(candidate.id, 'osm:r2667740');
  assert.equal(candidate.name, 'Spitzingsee - Rotwand');
  assert.equal(candidate.ways.length, 14);
  assert.equal(candidate.missingWays, 0);

  const result = stitchRelation(candidate.ways);
  assert.equal(result.fragments, 0);
  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.variants, []);
  assert.equal(result.line.length, 343, 'every node of the 14 ways exactly once');
  assert.equal(new Set(result.line.map(String)).size, 343);
  near(result.length_m, 6625, 0.005);
  near(result.length_m, networkLength(candidate.ways), 1e-9);
  near(result.length_m, haversine(result.line), 0.003);
  for (let i = 1; i < result.line.length; i++) {
    assert.ok(lineLength([result.line[i - 1], result.line[i]]) < 150, `no jump at point ${i}`);
  }
  // No elevation: the northern end comes first, which is the lake.
  assert.ok(lineLength([result.line[0], SPITZINGSEE]) < 50);
  assert.ok(lineLength([result.line.at(-1), ROTWAND_PEAK]) < 50);
});

test('real relation: order, direction and elevation source do not change the route', () => {
  const ways = waysFromOverpass(ROTWAND.elements);
  const reference = stitchRelation(ways);
  // A fixed shuffle: every third way reversed, the list rotated and interleaved.
  const shuffled = ways.map((w, i) => (i % 3 === 0 ? { id: w.id, nodes: w.nodes.slice().reverse() } : w));
  shuffled.sort((a, b) => ((a.id * 7919) % 101) - ((b.id * 7919) % 101));
  assert.notDeepEqual(shuffled.map((w) => w.id), ways.map((w) => w.id));
  assert.deepEqual(stitchRelation(shuffled), reference);

  // Height falls with the distance from the summit: the route runs lake -> summit and stops at the
  // node next to the summit cross; the last metres of the mapped path beyond it become a variant.
  const towardsPeak = (lon, lat) => 1884 - 0.15 * lineLength([[lon, lat], ROTWAND_PEAK]);
  const up = stitchRelation(shuffled, { eleAt: towardsPeak });
  assert.deepEqual(up.line, reference.line.slice(0, up.line.length));
  assert.ok(reference.line.length - up.line.length <= 5 && up.line.length < reference.line.length);
  assert.ok(lineLength([up.line.at(-1), ROTWAND_PEAK]) < 30);
  assert.equal(up.variants.length, 1);
  assert.deepEqual(up.variants[0], reference.line.slice(up.line.length - 1));
  near(up.length_m + lineLength(up.variants[0]), reference.length_m, 1e-9);

  // With the slope turned round the whole line comes out reversed.
  const towardsLake = (lon, lat) => 1884 - 0.15 * lineLength([[lon, lat], SPITZINGSEE]);
  assert.deepEqual(stitchRelation(shuffled, { eleAt: towardsLake }).line, reference.line.slice().reverse());
});

// --- peaks (scripts/bake/peaks.mjs) --------------------------------------------------------------

test('peaks: elevation tags are parsed defensively', () => {
  const cases = [
    ['1234', 1234], ['1234 m', 1234], ['1234m', 1234], ['1234.5', 1234.5], ['1234,5', 1234.5],
    ['1.234,5', 1234.5], ['1,234.5', 1234.5], ['1.234', 1234], ['1,234', 1234], ['2 962', 2962],
    [' 1884 ', 1884], ['ca. 1650 m', 1650], ['~1650', 1650], ['1650 m ü. NN', 1650], ['1650 müNN', 1650],
    ['4049 ft', 4049 * 0.3048], [1722, 1722], ['0', 0],
  ];
  for (const [raw, expected] of cases) {
    const value = parseEle(raw);
    assert.ok(value !== null && Math.abs(value - expected) < 1e-9, `${JSON.stringify(raw)} -> ${value}, expected ${expected}`);
  }
  for (const raw of ['', 'unknown', '1234;1236', '12-13', 'hoch', '-5', '1.2.3', 'm', null, undefined, NaN, {}]) {
    assert.equal(parseEle(raw), null, `${JSON.stringify(raw)} is not an elevation`);
  }
});

test('peaks: priority is mostly elevation, prominent peaks rank above all others', () => {
  const plain = (ele_m, extra = {}) => peakPrio({ ele_m, ...extra });
  assert.equal(plain(1000), 0);
  assert.ok(plain(2000) > plain(1500) && plain(2900) > plain(2000), 'rises with elevation');
  assert.ok(plain(1500, { wiki: true }) > plain(1500) && plain(1500, { cross: true }) > plain(1500));
  assert.ok(plain(1900) > plain(1500, { wiki: true, cross: true }), 'both bonuses together are worth less than 400 m of elevation');
  const bestOrdinary = plain(3000, { wiki: true, cross: true });
  const leastProminent = plain(1000, { prominence_m: 300 });
  assert.ok(bestOrdinary <= 70 && leastProminent >= 75 && leastProminent > bestOrdinary);
  assert.ok(plain(1800, { prominence_m: 299 }) < 75, 'just under 300 m of prominence is an ordinary peak');
  assert.ok(plain(2962, { prominence_m: 1746 }) > plain(2713, { prominence_m: 939 }));
  for (const prio of [plain(900), plain(1000), plain(2962, { prominence_m: 1746 }), plain(3500, { prominence_m: 5000, wiki: true, cross: true })]) {
    assert.ok(prio >= 0 && prio <= 100, `${prio} is inside 0..100`);
  }
});

test('peaks: bake keeps named peaks from 1,000 m, counts the rest and merges doubles', () => {
  const peak = (id, lon, lat, tags) => ({ type: 'node', id, lon, lat, tags: { natural: 'peak', ...tags } });
  const { peaks, counts, skipped } = bakePeaks([
    peak(1, 11.0, 47.5, { name: 'Hoher Berg', ele: '2100', prominence: '450', wikidata: 'Q1' }),
    peak(2, 11.1, 47.5, { name: 'Mittlerer Berg', ele: '1.650,4 m', 'summit:cross': 'yes' }),
    peak(3, 11.2, 47.5, { name: 'Hügel', ele: '840' }),
    peak(4, 11.3, 47.5, { ele: '1900' }),
    peak(5, 11.4, 47.5, { name: 'Ohne Höhe' }),
    peak(6, 11.5, 47.5, { name: 'Rätsel', ele: 'ca. viel' }),
    peak(7, 11.6, 47.5, { name: 'Tippfehler', ele: '18840' }),
    peak(8, 11.1004, 47.5002, { name: 'Mittlerer Berg', ele: '1648' }), // 37 m from node 2
    peak(9, 12.0, 47.6, { name: 'Mittlerer Berg', ele: '1300' }), // same name, another mountain
    { type: 'node', id: 10, lon: 11, lat: 47.5, tags: { natural: 'saddle', name: 'Joch', ele: '1500' } },
  ]);
  assert.deepEqual(counts, { nodes: 9, named: 8, withEleTag: 7, eleReadable: 6, elePlausible: 5, atLeastMinEle: 4, afterMerge: 3 });
  assert.deepEqual(skipped, { unreadable: ['Rätsel: ca. viel'], implausible: ['Tippfehler: 18840'] });
  assert.deepEqual(peaks.map((p) => p.id), ['osm:n1', 'osm:n2', 'osm:n9'], 'sorted by falling priority');
  const [high, middle] = peaks;
  assert.deepEqual(Object.keys(high), ['id', 'name', 'ele_m', 'lon', 'lat', 'x', 'z', 'prio']);
  assert.equal(high.ele_m, 2100);
  assert.ok(high.prio >= 75);
  assert.equal(middle.ele_m, 1650);
  assert.deepEqual([middle.x, middle.z], toModel(11.1, 47.5).map(Math.round));
  assert.equal(middle.prio, peakPrio({ ele_m: 1650.4, cross: true }));
});
