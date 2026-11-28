// Stitches the member ways of an OpenStreetMap route into one line plus variants.
// Pure: no three.js, no DOM.
//
// Route relations list their ways in arbitrary order and direction, often with side branches,
// doubled stretches and small gaps. The ways become a graph on OSM node ids (so a way is split
// wherever another one touches it), nearby loose ends are bridged, and the main line is a
// shortest path in the largest connected piece:
//   - with `eleAt`: from the lowest end node to the highest node,
//   - without it: the longest shortest path between two end nodes (the diameter of the graph),
//     started at its northern end; a closed loop is returned whole.
// Everything else in that piece becomes a variant. Ways whose member role says "variant",
// "alternative" or "shortcut" stay off the main line where the other ways connect without them.
// All lengths are true ground metres (model distance x groundScale, see CONTRACT.md).
//
// Also here, because the export QA and the tour bake share them: the list of tour candidates in
// an Overpass export (`tourCandidates`) and a measure of how far two lines run together
// (`overlapShare`).

import { toModel, groundScale } from '../geo/mercator.js';
import { distPointSegment } from '../geo/polygon.js';

/** Loose ends closer than this (true metres) to another piece are joined by a straight bridge. */
export const GAP_MAX_M = 80;

/** A bridge between two loose ends may be this much longer than one into the middle of a way and still win. */
const END_TO_END_BONUS_M = 15;

/** Member roles that mark a way as not part of the main route. */
const SIDE_ROLE = /variant|alternat|shortcut|excursion/i;

// --- lengths -------------------------------------------------------------------------------------

/** True ground length of one segment between two lon/lat points. */
function segmentLength(lonA, latA, lonB, latB) {
  const [xa, za] = toModel(lonA, latA);
  const [xb, zb] = toModel(lonB, latB);
  return Math.hypot(xb - xa, zb - za) * groundScale((latA + latB) / 2);
}

/** True ground length in metres of a polyline `[[lon, lat], ...]`. */
export function lineLength(line) {
  let sum = 0;
  for (let i = 1; i < line.length; i++) sum += segmentLength(line[i - 1][0], line[i - 1][1], line[i][0], line[i][1]);
  return sum;
}

/** True ground length in metres of a set of ways, every stretch counted once however often it is listed. */
export function networkLength(ways) {
  const g = buildGraph(ways);
  let sum = 0;
  for (const edges of g.adj) for (const edge of edges.values()) sum += edge.len;
  return sum / 2; // every edge sits in the lists of both its ends
}

// --- input ---------------------------------------------------------------------------------------

/**
 * Overpass ways written with `out body geom` (`nodes` and `geometry` aligned) -> input of stitchRelation.
 * Elements that are not ways, or ways without geometry, are dropped; a `role` on the element is kept.
 */
export function waysFromOverpass(elements) {
  const ways = [];
  for (const element of elements ?? []) {
    if (element?.type !== 'way' || !Array.isArray(element.nodes) || !Array.isArray(element.geometry)) continue;
    const nodes = [];
    element.nodes.forEach((id, i) => {
      const point = element.geometry[i];
      if (point) nodes.push({ id, lon: point.lon, lat: point.lat });
    });
    const way = { id: element.id, nodes };
    if (element.role) way.role = element.role;
    ways.push(way);
  }
  return ways;
}

// --- graph ---------------------------------------------------------------------------------------

const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Node-level graph: one vertex per OSM node id, one edge per pair of consecutive nodes (doubles merged). */
function buildGraph(ways) {
  const g = { index: new Map(), id: [], lon: [], lat: [], x: [], z: [], adj: [] };
  const vertex = (node) => {
    let v = g.index.get(node.id);
    if (v === undefined) {
      v = g.id.length;
      g.index.set(node.id, v);
      const [x, z] = toModel(node.lon, node.lat);
      g.id.push(node.id); g.lon.push(node.lon); g.lat.push(node.lat); g.x.push(x); g.z.push(z);
      g.adj.push(new Map());
    }
    return v;
  };
  for (const way of ways ?? []) {
    const side = SIDE_ROLE.test(way?.role ?? '');
    let prev = null;
    for (const node of way?.nodes ?? []) {
      if (!node || !Number.isFinite(node.lon) || !Number.isFinite(node.lat)) continue;
      // Vertices appear with their first edge, so a way of one node leaves nothing behind.
      if (prev && prev.id !== node.id) addEdge(g, vertex(prev), vertex(node), { side });
      prev = node;
    }
  }
  return g;
}

function addEdge(g, a, b, { side = false, gap = false } = {}) {
  const known = g.adj[a].get(b);
  if (known) {
    // The same stretch in a main way and in a side way belongs to the main route.
    if (!side) known.side = false;
    return known;
  }
  const edge = { len: dist(g, a, b), side, gap };
  g.adj[a].set(b, edge);
  g.adj[b].set(a, edge);
  return edge;
}

const dist = (g, a, b) => Math.hypot(g.x[b] - g.x[a], g.z[b] - g.z[a]) * groundScale((g.lat[a] + g.lat[b]) / 2);

/** Component label per vertex and the length of every component (bridges are not counted). */
function components(g) {
  const n = g.id.length;
  const label = new Int32Array(n).fill(-1);
  const length = [];
  for (let s = 0; s < n; s++) {
    if (label[s] >= 0) continue;
    const c = length.length;
    let sum = 0;
    label[s] = c;
    const stack = [s];
    while (stack.length) {
      const v = stack.pop();
      for (const [w, edge] of g.adj[v]) {
        if (!edge.gap) sum += edge.len;
        if (label[w] < 0) { label[w] = c; stack.push(w); }
      }
    }
    length.push(sum / 2); // every edge was seen from both sides
  }
  return { label, length };
}

/**
 * Joins loose ends to the nearest node of another piece when that is closer than `maxGap_m`,
 * shortest bridges first, and never two pieces twice. Two loose ends that face each other are
 * joined directly even if a node just behind one of them is slightly closer; that avoids a stub.
 */
function bridgeGaps(g, maxGap_m) {
  const n = g.id.length;
  const { label, length } = components(g);
  if (length.length < 2 || !(maxGap_m > 0)) return;
  const candidates = [];
  for (let e = 0; e < n; e++) {
    if (g.adj[e].size > 1) continue; // only loose ends reach out
    for (let m = 0; m < n; m++) {
      if (label[m] === label[e]) continue;
      // Cheap reject in model metres with a wide margin, the exact test in true metres follows.
      if (Math.abs(g.x[m] - g.x[e]) > maxGap_m * 2 || Math.abs(g.z[m] - g.z[e]) > maxGap_m * 2) continue;
      const d = dist(g, e, m);
      if (d >= maxGap_m) continue;
      const endToEnd = g.adj[m].size <= 1;
      if (endToEnd && byId(g.id[m], g.id[e]) < 0) continue; // the same pair comes up from the other side
      candidates.push({ e, m, d, endToEnd });
    }
  }
  const rank = (c) => (c.endToEnd ? c.d : c.d + END_TO_END_BONUS_M);
  candidates.sort((p, q) => rank(p) - rank(q) || byId(g.id[p.e], g.id[q.e]) || byId(g.id[p.m], g.id[q.m]));
  const parent = Array.from(length, (_, i) => i);
  const find = (c) => { while (parent[c] !== c) c = parent[c] = parent[parent[c]]; return c; };
  for (const { e, m } of candidates) {
    const a = find(label[e]), b = find(label[m]);
    if (a === b) continue;
    parent[a] = b;
    addEdge(g, e, m, { gap: true });
  }
}

/**
 * Splits ways into the groups that hang together through shared nodes or bridged gaps.
 * @returns {object[][]} groups of the input way objects in input order, the longest group first
 */
export function connectedGroups(ways, { maxGap_m = GAP_MAX_M } = {}) {
  const g = buildGraph(ways);
  bridgeGaps(g, maxGap_m);
  const { label, length } = components(g);
  const groups = length.map(() => []);
  for (const way of ways ?? []) {
    // Every node of a way lies in the same component; the first one that made it into the graph decides.
    const node = (way?.nodes ?? []).find((n) => n && g.index.has(n.id));
    if (node) groups[label[g.index.get(node.id)]].push(way);
  }
  return groups
    .map((group, c) => ({ group, length: length[c] }))
    .filter(({ group }) => group.length)
    .sort((a, b) => b.length - a.length)
    .map(({ group }) => group);
}

// --- shortest paths ------------------------------------------------------------------------------

/** Binary min-heap of [key, vertex] pairs. */
class Heap {
  constructor() { this.items = []; }
  get size() { return this.items.length; }
  push(key, value) {
    const items = this.items;
    let i = items.length;
    items.push([key, value]);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (items[p][0] <= items[i][0]) break;
      [items[p], items[i]] = [items[i], items[p]];
      i = p;
    }
  }
  pop() {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (items.length) {
      items[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < items.length && items[l][0] < items[m][0]) m = l;
        if (r < items.length && items[r][0] < items[m][0]) m = r;
        if (m === i) break;
        [items[m], items[i]] = [items[i], items[m]];
        i = m;
      }
    }
    return top;
  }
}

/** Shortest distances and predecessors from `source` over the edges accepted by `allow`. */
function dijkstra(g, source, allow) {
  const n = g.id.length;
  const d = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const heap = new Heap();
  d[source] = 0;
  heap.push(0, source);
  while (heap.size) {
    const [key, v] = heap.pop();
    if (key > d[v]) continue;
    for (const [w, edge] of g.adj[v]) {
      if (!allow(edge)) continue;
      const next = key + edge.len;
      // Equal distances are settled by node id, so the result does not depend on the input order.
      if (next < d[w] || (next === d[w] && prev[w] >= 0 && byId(g.id[v], g.id[prev[w]]) < 0)) {
        const shorter = next < d[w];
        d[w] = next;
        prev[w] = v;
        if (shorter) heap.push(next, w);
      }
    }
  }
  return { d, prev };
}

function pathTo(prev, target) {
  const path = [];
  for (let v = target; v >= 0; v = prev[v]) path.push(v);
  return path.reverse();
}

/** Vertex of a list with the largest `sign * value(v)`; ties go to the smaller node id. */
function pick(g, list, value, sign) {
  let best = -1;
  for (const v of list) {
    if (best < 0) { best = v; continue; }
    const diff = (value(v) - value(best)) * sign;
    if (diff > 0 || (diff === 0 && byId(g.id[v], g.id[best]) < 0)) best = v;
  }
  return best;
}

/** Start of a line when no elevation is known: the northernmost vertex, then the easternmost. */
function northernmost(g, list) {
  let best = list[0];
  for (const v of list) {
    if (g.lat[v] > g.lat[best] || (g.lat[v] === g.lat[best]
      && (g.lon[v] > g.lon[best] || (g.lon[v] === g.lon[best] && byId(g.id[v], g.id[best]) < 0)))) best = v;
  }
  return best;
}

/** A closed loop as a path that returns to its start, clockwise on the map from the northernmost vertex. */
function ringPath(g, verts, allow) {
  const start = northernmost(g, verts);
  const first = [...g.adj[start]].filter(([, edge]) => allow(edge)).map(([w]) => w).sort((a, b) => byId(g.id[a], g.id[b]))[0];
  const path = [start, first];
  for (let prev = start, v = first; v !== start;) {
    let next = prev;
    for (const [w, edge] of g.adj[v]) if (allow(edge) && w !== prev) next = w;
    prev = v; v = next;
    path.push(v);
  }
  let area = 0; // shoelace in lon/lat: positive is counter-clockwise
  for (let i = 1; i < path.length; i++) area += g.lon[path[i - 1]] * g.lat[path[i]] - g.lon[path[i]] * g.lat[path[i - 1]];
  return area > 0 ? path.reverse() : path;
}

/**
 * Main line inside one connected set of vertices, over the edges accepted by `allow`.
 * @returns {number[]} vertex path (a closed loop repeats its first vertex at the end)
 */
function mainPath(g, verts, allow, eleAt) {
  const degree = (v) => { let k = 0; for (const edge of g.adj[v].values()) if (allow(edge)) k++; return k; };
  const ends = verts.filter((v) => degree(v) === 1);

  if (eleAt) {
    const ele = new Map();
    for (const v of verts) {
      const e = eleAt(g.lon[v], g.lat[v]);
      if (Number.isFinite(e)) ele.set(v, e);
    }
    const known = verts.filter((v) => ele.has(v));
    if (known.length >= 2) {
      const knownEnds = ends.filter((v) => ele.has(v));
      const start = pick(g, knownEnds.length ? knownEnds : known, (v) => ele.get(v), -1);
      const top = pick(g, known.filter((v) => v !== start), (v) => ele.get(v), 1);
      return pathTo(dijkstra(g, start, allow).prev, top);
    }
  }

  if (ends.length === 0 && verts.every((v) => degree(v) === 2)) return ringPath(g, verts, allow);

  let from = -1, to = -1, best = -1;
  if (ends.length >= 2) {
    // Diameter: the two end nodes that are farthest apart along the route.
    const ordered = ends.slice().sort((a, b) => byId(g.id[a], g.id[b]));
    for (let i = 0; i < ordered.length - 1; i++) {
      const { d } = dijkstra(g, ordered[i], allow);
      for (let j = i + 1; j < ordered.length; j++) {
        if (d[ordered[j]] > best && d[ordered[j]] < Infinity) { best = d[ordered[j]]; from = ordered[i]; to = ordered[j]; }
      }
    }
  } else {
    // A loop with at most one loose end: run from that end (or the northernmost node) to the farthest node.
    from = ends.length ? ends[0] : northernmost(g, verts);
    const { d } = dijkstra(g, from, allow);
    to = pick(g, verts.filter((v) => v !== from && d[v] < Infinity), (v) => d[v], 1);
  }
  if (from < 0 || to < 0) return [];
  // Without elevations the direction is a convention only: start at the northern end.
  if (northernmost(g, [from, to]) !== from) [from, to] = [to, from];
  return pathTo(dijkstra(g, from, allow).prev, to);
}

/** Largest connected piece (by length) of the edges accepted by `allow` among `verts`. */
function largestPiece(g, verts, allow) {
  const seen = new Set();
  let best = [], bestLength = -1;
  for (const s of verts) {
    if (seen.has(s)) continue;
    const piece = [s];
    let sum = 0;
    seen.add(s);
    for (let i = 0; i < piece.length; i++) {
      for (const [w, edge] of g.adj[piece[i]]) {
        if (!allow(edge)) continue;
        sum += edge.len;
        if (!seen.has(w)) { seen.add(w); piece.push(w); }
      }
    }
    if (sum > bestLength) { bestLength = sum; best = piece; }
  }
  return best;
}

/** Everything in the component that is not on the main path, cut into polylines at the path and at junctions. */
function variantPaths(g, verts, path) {
  const onLine = new Set(path);
  const used = new Set();
  const key = (a, b) => (a < b ? a * g.id.length + b : b * g.id.length + a);
  for (let i = 1; i < path.length; i++) used.add(key(path[i - 1], path[i]));
  const free = (v) => [...g.adj[v].keys()].filter((w) => !used.has(key(v, w))).sort((a, b) => byId(g.id[a], g.id[b]));
  const restDegree = new Map(verts.map((v) => [v, free(v).length]));
  const isBreak = (v) => onLine.has(v) || restDegree.get(v) !== 2;

  const variants = [];
  const queue = [...onLine]; // in the order of the line, so variants come out as they leave it
  const queued = new Set(queue);
  const trace = (start) => {
    for (const first of free(start)) {
      if (used.has(key(start, first))) continue; // taken a moment ago from the other side of a loop
      const chain = [start];
      let prev = start, v = first;
      for (;;) {
        used.add(key(prev, v));
        chain.push(v);
        if (isBreak(v)) break;
        const next = free(v)[0];
        if (next === undefined) break;
        prev = v; v = next;
      }
      if (!queued.has(v)) { queued.add(v); queue.push(v); }
      variants.push(chain);
    }
  };
  for (let i = 0; i < queue.length; i++) trace(queue[i]);
  // Every leftover edge hangs on the line in a connected component; sweep anyway so nothing is lost.
  for (const v of verts) if (free(v).length) trace(v);
  return variants;
}

// --- stitching -----------------------------------------------------------------------------------

/**
 * @param {{id:number|string, role?:string, nodes:{id:number|string, lon:number, lat:number}[]}[]} ways
 *   member ways in any order and direction; an optional `role` such as "variant", "alternative" or
 *   "shortcut" (OSM member roles) keeps a way off the main line as long as the other ways connect
 * @param {{eleAt?:(lon:number, lat:number)=>number, maxGap_m?:number}} [options]
 *   `eleAt` gives the line its direction (lowest end to highest point); `maxGap_m` (default
 *   GAP_MAX_M) is the longest distance a loose end is bridged over
 * @returns {{line:number[][], variants:number[][][],
 *   gaps:{from:number[], to:number[], length_m:number, onLine:boolean}[], fragments:number, length_m:number}}
 *   `line` and `variants` are `[[lon, lat], ...]`; `gaps` lists the bridges inside the kept piece
 *   (`onLine`: the main line crosses it); `fragments` counts the pieces that stayed separate and
 *   were dropped; `length_m` is the length of `line`
 */
export function stitchRelation(ways, { eleAt, maxGap_m = GAP_MAX_M } = {}) {
  const g = buildGraph(ways);
  if (g.id.length === 0) return { line: [], variants: [], gaps: [], fragments: 0, length_m: 0 };
  bridgeGaps(g, maxGap_m);

  const { label, length } = components(g);
  let kept = 0;
  for (let c = 1; c < length.length; c++) if (length[c] > length[kept]) kept = c;
  const verts = [];
  for (let v = 0; v < g.id.length; v++) if (label[v] === kept) verts.push(v);

  // The main line stays on ways without a side role where those hang together.
  const main = (edge) => !edge.side;
  const mainVerts = largestPiece(g, verts, main);
  let path = mainVerts.length > 1 ? mainPath(g, mainVerts, main, eleAt) : [];
  if (path.length < 2) path = mainPath(g, verts, () => true, eleAt);

  const point = (v) => [g.lon[v], g.lat[v]];
  const line = path.map(point);
  const onLine = new Set();
  for (let i = 1; i < path.length; i++) onLine.add(g.adj[path[i - 1]].get(path[i]));
  const gaps = [];
  for (const v of verts) {
    for (const [w, edge] of g.adj[v]) {
      if (edge.gap && byId(g.id[v], g.id[w]) < 0) gaps.push({ from: point(v), to: point(w), length_m: edge.len, onLine: onLine.has(edge) });
    }
  }
  gaps.sort((a, b) => b.onLine - a.onLine || a.from[0] - b.from[0] || a.from[1] - b.from[1]);

  return {
    line,
    variants: variantPaths(g, verts, path).map((chain) => chain.map(point)),
    gaps,
    fragments: length.length - 1,
    length_m: lineLength(line),
  };
}

// --- overlap of two lines ------------------------------------------------------------------------

/**
 * Grid of the segments of some polylines `[[lon, lat], ...]`, for repeated overlapShare calls.
 * @param {number[][][]} lines
 * @param {number} [cell_m] cell size in model metres
 */
export function lineIndex(lines, cell_m = 100) {
  const index = { cell_m, cells: new Map(), segments: [] };
  for (const line of lines ?? []) {
    let prev = null;
    for (const [lon, lat] of line) {
      const p = toModel(lon, lat);
      if (prev) {
        const segment = [prev, p];
        index.segments.push(segment);
        const i0 = Math.floor(Math.min(prev[0], p[0]) / cell_m), i1 = Math.floor(Math.max(prev[0], p[0]) / cell_m);
        const j0 = Math.floor(Math.min(prev[1], p[1]) / cell_m), j1 = Math.floor(Math.max(prev[1], p[1]) / cell_m);
        for (let i = i0; i <= i1; i++) {
          for (let j = j0; j <= j1; j++) {
            const key = `${i},${j}`;
            const cell = index.cells.get(key);
            if (cell) cell.push(segment); else index.cells.set(key, [segment]);
          }
        }
      }
      prev = p;
    }
  }
  return index;
}

/** True when a segment of the index passes within `reach` model metres of model point (x, z). */
function nearIndex(index, x, z, reach) {
  const c = index.cell_m;
  for (let i = Math.floor((x - reach) / c); i <= Math.floor((x + reach) / c); i++) {
    for (let j = Math.floor((z - reach) / c); j <= Math.floor((z + reach) / c); j++) {
      const cell = index.cells.get(`${i},${j}`);
      if (!cell) continue;
      for (const [a, b] of cell) if (distPointSegment([x, z], a, b) <= reach) return true;
    }
  }
  return false;
}

/**
 * Share (0..1) of the length of `line` that runs within `tolerance_m` (true metres) of other lines.
 * @param {number[][]} line `[[lon, lat], ...]`
 * @param {number[][][]|object} others polylines, or a `lineIndex` of them
 * @param {number} [tolerance_m]
 * @param {number} [step_m] the line is tested in pieces of at most this length
 */
export function overlapShare(line, others, tolerance_m = 30, step_m = 20) {
  const index = Array.isArray(others) ? lineIndex(others) : others;
  if (!index?.segments.length) return 0;
  let total = 0, shared = 0;
  for (let i = 1; i < line.length; i++) {
    const [ax, az] = toModel(line[i - 1][0], line[i - 1][1]);
    const [bx, bz] = toModel(line[i][0], line[i][1]);
    const scale = groundScale((line[i - 1][1] + line[i][1]) / 2);
    const len = Math.hypot(bx - ax, bz - az) * scale;
    const pieces = Math.max(1, Math.ceil(len / step_m));
    let hits = 0;
    for (let k = 0; k < pieces; k++) {
      const t = (k + 0.5) / pieces;
      if (nearIndex(index, ax + (bx - ax) * t, az + (bz - az) * t, tolerance_m / scale)) hits++;
    }
    total += len;
    shared += len * (hits / pieces);
  }
  return total > 0 ? shared / total : 0;
}

// --- tour candidates of an export ----------------------------------------------------------------

/** OSM `piste:difficulty` values from easy to hard. */
export const DIFFICULTY_ORDER = Object.freeze(['novice', 'easy', 'intermediate', 'advanced', 'expert', 'freeride', 'extreme']);

const cleanName = (name) => (typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '');
const elementLength = (element) => lineLength((element.geometry ?? []).filter(Boolean).map((p) => [p.lon, p.lat]));

/** Hardest `piste:difficulty` among some way elements, or undefined. */
function hardestDifficulty(elements) {
  let best = -1;
  for (const element of elements) best = Math.max(best, DIFFICULTY_ORDER.indexOf(element.tags?.['piste:difficulty']));
  return best >= 0 ? DIFFICULTY_ORDER[best] : undefined;
}

/**
 * Tour candidates in an Overpass export:
 *   - every relation (ways of member relations included), id `osm:r<relation id>`;
 *   - the ways that belong to no relation, grouped by name; the same name further apart than
 *     `sameNameWithin_m` gives separate candidates; id `osm:w<smallest way id>`;
 *   - the unnamed ways that belong to no relation, grouped by what hangs together (name `null`).
 * @param {{elements:object[]}} relationsExport relations and their member ways (`out body; way(r); out body geom`)
 * @param {{elements:object[]}} waysExport tagged ways (`out body geom`)
 * @returns {{id:string, kind:'relation'|'ways', name:string|null, tags:object, elements:object[], ways:object[],
 *   missingWays:number, childOf:string[]}[]} `elements` are the Overpass ways (with their `role`
 *   for relations), `ways` the same as input for stitchRelation; `tags` are the relation's tags, or
 *   for a group of ways the tags of its longest way with the hardest `piste:difficulty` of the group
 */
export function tourCandidates(relationsExport, waysExport, { sameNameWithin_m = 500 } = {}) {
  const relations = [];
  const wayById = new Map();
  for (const element of waysExport?.elements ?? []) if (element.type === 'way') wayById.set(element.id, element);
  for (const element of relationsExport?.elements ?? []) {
    if (element.type === 'way') wayById.set(element.id, element);
    else if (element.type === 'relation') relations.push(element);
  }
  const relationById = new Map(relations.map((r) => [r.id, r]));
  const inRelation = new Set();
  const parents = new Map(relations.map((r) => [r.id, []]));
  const candidates = [];

  for (const relation of relations) {
    const elements = [];
    let missingWays = 0;
    const visited = new Set([relation.id]);
    const collect = (rel, inherited) => {
      for (const member of rel.members ?? []) {
        const role = member.role || inherited;
        if (member.type === 'way') {
          inRelation.add(member.ref);
          const element = wayById.get(member.ref);
          if (element) elements.push(role ? { ...element, role } : element); else missingWays++;
        } else if (member.type === 'relation' && relationById.has(member.ref) && !visited.has(member.ref)) {
          visited.add(member.ref);
          if (rel === relation) parents.get(member.ref).push(`osm:r${relation.id}`);
          collect(relationById.get(member.ref), role);
        }
      }
    };
    collect(relation, '');
    candidates.push({
      id: `osm:r${relation.id}`, kind: 'relation', name: cleanName(relation.tags?.name) || null,
      tags: relation.tags ?? {}, elements, ways: waysFromOverpass(elements), missingWays, childOf: parents.get(relation.id),
    });
  }

  const standalone = (waysExport?.elements ?? []).filter((e) => e.type === 'way' && !inRelation.has(e.id));
  const byName = new Map();
  for (const element of standalone) {
    const key = cleanName(element.tags?.name).toLowerCase();
    if (byName.has(key)) byName.get(key).push(element); else byName.set(key, [element]);
  }
  const groups = [];
  for (const [key, list] of byName) {
    const byWayId = new Map(list.map((e) => [e.id, e]));
    // Unnamed ways only belong together when they touch; a shared name also holds a broken route together.
    for (const group of connectedGroups(waysFromOverpass(list), { maxGap_m: key ? sameNameWithin_m : GAP_MAX_M })) {
      const elements = group.map((w) => byWayId.get(w.id)).sort((a, b) => byId(a.id, b.id));
      const longest = elements.reduce((a, b) => (elementLength(b) > elementLength(a) ? b : a));
      const tags = { ...longest.tags };
      const hardest = hardestDifficulty(elements);
      if (hardest) tags['piste:difficulty'] = hardest;
      groups.push({
        id: `osm:w${elements[0].id}`, kind: 'ways', name: cleanName(longest.tags?.name) || null,
        tags, elements, ways: waysFromOverpass(elements), missingWays: 0, childOf: [], sortId: elements[0].id,
      });
    }
  }
  groups.sort((a, b) => byId(a.sortId, b.sortId));
  for (const { sortId, ...group } of groups) candidates.push(group);
  return candidates;
}
