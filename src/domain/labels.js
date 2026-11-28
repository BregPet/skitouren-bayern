// Screen-space declutter for labels and pins, and a line-of-sight test over a height function.
// Pure: no three.js, no DOM.

const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);

/**
 * Greedy label placement. Candidates are taken in order of priority; one is accepted when one of
 * its boxes lies inside the viewport, keeps `margin` pixels of distance to every box accepted
 * before it and the candidate passes its own (lazy) visibility test.
 *
 * @param {Array<{id:(string|number), x:number, y:number, w:number, h:number, priority?:number,
 *   alt?:Array<{x:number, y:number, w?:number, h?:number}>, test?:() => boolean}>} candidates
 *   box with its top-left corner at (x, y), in CSS pixels; `alt` lists other places for the same
 *   label, tried in order when the first one is taken; `test` is only called for a candidate that
 *   has found room (use it for the terrain occlusion ray, which is too expensive to run for all)
 * @param {{width:number, height:number, margin?:number, max?:number, stick?:number, cell?:number,
 *   inset?:{left?:number, top?:number, right?:number, bottom?:number},
 *   blocked?:Array<{x:number, y:number, w:number, h:number}>}} viewport
 *   `max` caps the number of labels, `stick` is the priority bonus of a label that was visible in
 *   the previous pass (keeps labels from flickering when two candidates are about equal),
 *   `inset` reserves screen edges (panels), `blocked` are boxes that must stay free, `cell` is
 *   the size of the collision grid
 * @param {Set<(string|number)>|Map<(string|number), {slot:number}>|null} [prev] the previous pass:
 *   a Set of ids or the Map this function returned (then a label first tries the place it had)
 * @returns {Map<(string|number), {x:number, y:number, w:number, h:number, slot:number}>} the box
 *   of every accepted candidate; `slot` 0 is the candidate's own box, k the k-th alternative
 */
export function placeLabels(candidates, viewport, prev = null) {
  const out = new Map();
  const width = viewport?.width, height = viewport?.height;
  if (!Array.isArray(candidates) || !(width > 0) || !(height > 0)) return out;
  const margin = Math.max(0, num(viewport.margin, 2));
  const max = viewport.max === undefined ? Infinity : Math.max(0, viewport.max);
  const stick = num(viewport.stick, 0);
  const cell = Math.max(8, num(viewport.cell, 64));
  const x0 = num(viewport.inset?.left, 0), y0 = num(viewport.inset?.top, 0);
  const x1 = width - num(viewport.inset?.right, 0), y1 = height - num(viewport.inset?.bottom, 0);
  const inside = (b) => b.w > 0 && b.h > 0 && Number.isFinite(b.x) && Number.isFinite(b.y)
    && b.x >= x0 && b.y >= y0 && b.x + b.w <= x1 && b.y + b.h <= y1;

  const list = [];
  for (const c of candidates) {
    if (!c) continue;
    // the places of this candidate that lie inside the viewport, the previous one first
    const boxes = [];
    const own = { x: c.x, y: c.y, w: c.w, h: c.h, slot: 0 };
    if (inside(own)) boxes.push(own);
    if (Array.isArray(c.alt)) {
      c.alt.forEach((a, k) => {
        const box = { x: a?.x, y: a?.y, w: a?.w ?? c.w, h: a?.h ?? c.h, slot: k + 1 };
        if (inside(box)) boxes.push(box);
      });
    }
    if (!boxes.length) continue;
    const before = prev?.has(c.id) ? prev.get?.(c.id)?.slot : undefined;
    if (before > 0) {
      const at = boxes.findIndex((b) => b.slot === before);
      if (at > 0) boxes.unshift(...boxes.splice(at, 1));
    }
    list.push({ c, boxes, score: num(c.priority, 0) + (stick && prev?.has(c.id) ? stick : 0) });
  }
  list.sort((a, b) => b.score - a.score || (a.c.id < b.c.id ? -1 : a.c.id > b.c.id ? 1 : 0));

  // Uniform grid over the screen; every cell lists the boxes that touch it.
  const cols = Math.ceil(width / cell), rows = Math.ceil(height / cell);
  const grid = new Array(cols * rows);
  const col = (x) => Math.max(0, Math.min(cols - 1, Math.floor(x / cell)));
  const row = (y) => Math.max(0, Math.min(rows - 1, Math.floor(y / cell)));
  const insert = (bx, by, bw, bh) => {
    const rect = [bx, by, bx + bw, by + bh];
    for (let r = row(by); r <= row(by + bh); r++) {
      for (let k = col(bx); k <= col(bx + bw); k++) (grid[r * cols + k] ??= []).push(rect);
    }
  };
  const free = (bx, by, bw, bh) => {
    const ax0 = bx - margin, ay0 = by - margin, ax1 = bx + bw + margin, ay1 = by + bh + margin;
    for (let r = row(ay0); r <= row(ay1); r++) {
      for (let k = col(ax0); k <= col(ax1); k++) {
        const rects = grid[r * cols + k];
        if (!rects) continue;
        for (const q of rects) if (ax0 < q[2] && ax1 > q[0] && ay0 < q[3] && ay1 > q[1]) return false;
      }
    }
    return true;
  };

  for (const b of viewport.blocked ?? []) {
    if (b && b.w > 0 && b.h > 0 && Number.isFinite(b.x) && Number.isFinite(b.y)) insert(b.x, b.y, b.w, b.h);
  }
  for (const { c, boxes } of list) {
    if (out.size >= max) break;
    const box = boxes.find((b) => free(b.x, b.y, b.w, b.h));
    if (!box) continue;
    if (typeof c.test === 'function' && !c.test()) continue;
    insert(box.x, box.y, box.w, box.h);
    out.set(c.id, box);
  }
  return out;
}

/**
 * The ids that placeLabels accepts (same arguments).
 * @returns {Set<(string|number)>}
 */
export function declutter(candidates, viewport, prev = null) {
  return new Set(placeLabels(candidates, viewport, prev).keys());
}

/**
 * True if the terrain blocks the line of sight from `eye` to `point`. Marches a short ray from
 * the point towards the eye and compares it with the surface.
 * @param {(x:number, z:number) => number} heightAt true metres in the model frame, NaN outside
 * @param {[number, number, number]} point world position (y already multiplied by the exaggeration)
 * @param {[number, number, number]} eye world position of the camera
 * @param {{exaggeration?:number, range?:number, step?:number, grow?:number, lift?:number, ceiling?:number}} [opts]
 *   `range` length of the ray in metres (occluders further from the point are ignored), `step`
 *   sample spacing near the point and near the eye, `grow` lets the spacing rise in between (the
 *   step is at least `grow` times the distance to the nearer end; 0 keeps it even, so a long ray
 *   stays affordable and a slope right in front of the camera is still found), `lift` world
 *   metres the ray starts above the point (so the point's own ground does not hide it),
 *   `ceiling` world height above which there is no terrain (the march stops there)
 */
export function occluded(heightAt, point, eye, { exaggeration = 1, range = 12000, step = 80, grow = 0, lift = 25, ceiling = Infinity } = {}) {
  const px = point[0], py = point[1] + lift, pz = point[2];
  let dx = eye[0] - px, dy = eye[1] - py, dz = eye[2] - pz;
  const dist = Math.hypot(dx, dy, dz);
  if (!(dist > step)) return false;
  dx /= dist; dy /= dist; dz /= dist;
  let reach = Math.min(range, dist);
  if (dy > 0 && Number.isFinite(ceiling)) reach = Math.min(reach, (ceiling - py) / dy);
  for (let t = step; t < reach; t += Math.max(step, Math.min(t, dist - t) * grow)) {
    const ground = heightAt(px + dx * t, pz + dz * t);
    if (ground * exaggeration > py + dy * t) return true; // NaN (outside the grid) compares false
  }
  return false;
}
