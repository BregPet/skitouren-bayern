// Peak names and tour summit labels as a pooled DOM layer over the canvas.
//
// Two rhythms: every camera change only moves the labels that are shown (one transform each, no
// layout), and a declutter pass, at most every PASS_MS, decides which labels are shown. Labels
// fade in and out; elevations are the surveyed values from the data, the terrain is only used to
// place the anchor on the model.

import * as THREE from 'three';
import { placeLabels, occluded } from '../domain/labels.js';

const PASS_MS = 140;      // shortest time between two declutter passes
const FADE_MS = 200;
const POOL = 72;
const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const NAME_FONT = `600 12px ${FONT}`;
const ELE_FONT = `500 10.5px ${FONT}`;
const GAP = 9;            // pixels between the anchor on the terrain and the text box
const SIDE = 8;           // the same for a label beside its anchor
const DIAG = 5;           // ... and for a label at a corner of its anchor
// places of a label around its point, in order of preference: above, right, left, below, then the corners
const SLOT_CLASS = ['', ' at-r', ' at-l', ' at-b', ' at-ne', ' at-nw', ' at-se', ' at-sw'];
const MARGIN = 6;         // free pixels between two labels
const BLOCK_SHRINK = 2;   // ... of which a foreign box (a station pin) gives up this many
/** No terrain above this (true metres); the occlusion ray stops there. */
const CEILING_M = 3100;
/** Line of sight all the way to the camera: samples every 80 m near the point and near the camera, sparser in between. */
export const SIGHT = Object.freeze({ range: Infinity, step: 80, grow: 0.03 });

const CSS = /* css */ `
.skt-layer { position: absolute; inset: 0; overflow: hidden; pointer-events: none; contain: strict; }
.skt-labels { z-index: 2; }
.skt-label { position: absolute; left: 0; top: 0; width: 0; height: 0; opacity: 0; will-change: transform, opacity;
  transition: opacity ${FADE_MS}ms ease; font-family: ${FONT}; color: #17212b; }
.skt-label.is-on { opacity: 1; }
.skt-label__box { position: absolute; left: 0; bottom: ${GAP}px; transform: translateX(-50%); white-space: nowrap; text-align: center;
  -webkit-text-stroke: 3px rgb(255 255 255 / 0.9); paint-order: stroke fill; line-height: 1; }
.skt-label__name { display: block; font: ${NAME_FONT}; line-height: 14px; letter-spacing: 0.01em; }
.skt-label__ele { display: block; font: ${ELE_FONT}; line-height: 12px; font-variant-numeric: tabular-nums; color: #3a4754; }
.skt-label__dot { position: absolute; left: -2.5px; top: -2.5px; width: 5px; height: 5px; border-radius: 50%;
  background: #2b3642; box-shadow: 0 0 0 1.5px rgb(255 255 255 / 0.9); }
/* other places of a label when the one above its point is taken: right, left, below */
.skt-label.at-r .skt-label__box { left: ${SIDE}px; bottom: auto; top: 0; transform: translateY(-50%); text-align: left; }
.skt-label.at-l .skt-label__box { left: auto; right: ${SIDE}px; bottom: auto; top: 0; transform: translateY(-50%); text-align: right; }
.skt-label.at-b .skt-label__box { bottom: auto; top: ${GAP - 2}px; }
.skt-label.at-ne .skt-label__box { left: ${DIAG}px; bottom: 1px; transform: none; text-align: left; }
.skt-label.at-nw .skt-label__box { left: auto; right: ${DIAG}px; bottom: 1px; transform: none; text-align: right; }
.skt-label.at-se .skt-label__box { left: ${DIAG}px; bottom: auto; top: 1px; transform: none; text-align: left; }
.skt-label.at-sw .skt-label__box { left: auto; right: ${DIAG}px; bottom: auto; top: 1px; transform: none; text-align: right; }
.skt-label.is-tour .skt-label__dot { background: var(--skt-tour, #8f1fc4); }
.skt-label.is-tour .skt-label__name { color: #3d0f57; }
.skt-label.is-selected { z-index: 2; }
.skt-label.is-selected .skt-label__box { bottom: ${GAP + 4}px; padding: 4px 8px 3px; border-radius: 6px; background: var(--skt-tour, #8f1fc4);
  color: #fff; -webkit-text-stroke: 0; box-shadow: 0 1px 6px rgb(20 10 40 / 0.35), 0 0 0 1.5px rgb(255 255 255 / 0.9); }
.skt-label.is-selected .skt-label__name, .skt-label.is-selected .skt-label__ele { color: #fff; }
.skt-label.is-selected .skt-label__dot { display: none; }
@media (prefers-reduced-motion: reduce) { .skt-label { transition: none; } }
`;

/** Adds a stylesheet once per document. */
export function injectStyle(id, css) {
  if (document.getElementById(id)) return;
  const style = document.createElement('style');
  style.id = id;
  style.textContent = css;
  document.head.appendChild(style);
}

/** A full-size, click-through layer inside the container (which must be positioned). */
export function createLayer(container, className) {
  injectStyle('skt-layer-style', CSS);
  const layer = document.createElement('div');
  layer.className = `skt-layer ${className}`;
  if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
  container.appendChild(layer);
  return layer;
}

let measureContext = null;
const measured = new Map();
/** Width of a text in CSS pixels (cached). */
export function textWidth(font, text) {
  const key = `${font}|${text}`;
  let width = measured.get(key);
  if (width === undefined) {
    measureContext ??= document.createElement('canvas').getContext('2d');
    measureContext.font = font;
    width = measureContext.measureText(text).width;
    measured.set(key, width);
  }
  return width;
}

/**
 * Projects model positions to CSS pixels of the canvas. `refresh()` reads the camera and returns
 * true if the picture changed since the last call; `project(x, y, z)` takes true metres (the
 * exaggeration is applied here) and fills `out` = [sx, sy, depth], depth <= 0 behind the camera.
 * The size comes from the renderer (the size scene.js gave it), not from the DOM: no layout is
 * forced and it always matches the camera's aspect, also in the frame of a window resize.
 */
export function createProjector(app) {
  const m = new THREE.Matrix4();
  const size = new THREE.Vector2();
  const last = new Float64Array(19);
  const state = {
    width: 1, height: 1, exaggeration: 1, distance: 1, eye: [0, 0, 0], out: [0, 0, 0],
    /** True if the last refresh() found a new canvas size (then the layout is redone at once). */
    resized: false,
    refresh() {
      const { camera } = app;
      camera.updateMatrixWorld();
      m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      app.renderer.getSize(size);
      state.width = size.x || 1;
      state.height = size.y || 1;
      state.exaggeration = app.exaggeration;
      state.distance = camera.position.distanceTo(app.controls.target);
      camera.position.toArray(state.eye);
      const e = m.elements;
      state.resized = last[16] !== state.width || last[17] !== state.height;
      let changed = state.resized || last[18] !== state.exaggeration;
      for (let i = 0; i < 16; i++) {
        if (last[i] !== e[i]) { changed = true; last[i] = e[i]; }
      }
      last[16] = state.width; last[17] = state.height; last[18] = state.exaggeration;
      return changed;
    },
    project(x, y, z) {
      const e = m.elements, wy = y * state.exaggeration, out = state.out;
      const w = e[3] * x + e[7] * wy + e[11] * z + e[15];
      out[2] = w;
      if (w <= 0) return out;
      out[0] = ((e[0] * x + e[4] * wy + e[8] * z + e[12]) / w + 1) * 0.5 * state.width;
      out[1] = (1 - (e[1] * x + e[5] * wy + e[9] * z + e[13]) / w) * 0.5 * state.height;
      return out;
    },
    dispose() {},
  };
  return state;
}

/** Position of an element: whole device pixels keep the text sharp. */
export function place(el, x, y) {
  const r = window.devicePixelRatio || 1;
  el.style.transform = `translate3d(${Math.round(x * r) / r}px,${Math.round(y * r) / r}px,0)`;
}

/**
 * @param {object} app from createScene
 * @param {HTMLElement} container positioned element that holds the canvas
 * @param {{heightAt:(x:number, z:number) => number, unit?:string, tourColor?:string}} opts
 *   `heightAt`: surface height in true metres; it is sampled anew in every pass, so a function
 *   that returns sharper terrain later needs no extra call
 */
export function createLabels(app, container, { heightAt, unit = 'm', tourColor } = {}) {
  const layer = createLayer(container, 'skt-labels');
  if (tourColor) layer.style.setProperty('--skt-tour', tourColor);
  const projector = createProjector(app);

  // pool of label elements; every one exists from the start, so a fade-in always has a start state
  const free = [];
  for (let i = 0; i < POOL; i++) {
    const el = document.createElement('div');
    el.className = 'skt-label';
    el.innerHTML = '<div class="skt-label__box"><span class="skt-label__name"></span><span class="skt-label__ele"></span></div><i class="skt-label__dot"></i>';
    place(el, -9999, -9999);
    layer.appendChild(el);
    free.push(el);
  }

  let peaks = [];        // candidates of kind 'gipfel'
  let summits = [];      // candidates of kind 'touren' (one per summit, shared by its tours)
  let selectedTour = null;
  const kinds = { gipfel: true, touren: true };
  let inset = null;
  let blockers = null;   // () => [{ x, y, w, h }]
  let shown = new Map();  // id -> { slot } of the last pass
  const active = new Map(); // id -> { el, cand, leaving: timestamp | 0 }
  let dirty = true;
  let lastPass = -Infinity;
  let timer = 0;
  const stats = { shown: 0, candidates: 0, pass_ms: 0, pass_avg_ms: 0, move_ms: 0, move_avg_ms: 0, passes: 0 };

  const eleText = (ele_m) => `${Math.round(ele_m)} ${unit}`;
  function candidate(id, kind, name, ele_m, x, z, prio) {
    const ele = Number.isFinite(ele_m) ? eleText(ele_m) : '';
    const w = Math.max(textWidth(NAME_FONT, name), textWidth(ELE_FONT, ele)) + 6;
    return { id, kind, name, ele, x, z, prio, w, h: ele ? 26 : 14, tourIds: null, peakId: null };
  }

  function setPeaks(list) {
    peaks = (list ?? []).filter((p) => p && p.name && Number.isFinite(p.x) && Number.isFinite(p.z))
      .map((p) => candidate(p.id, 'gipfel', p.name, p.ele_m, p.x, p.z, Number.isFinite(p.prio) ? p.prio : 0));
    link();
    dirty = true;
  }

  function setTours(list) {
    summits = [];
    for (const tour of list ?? []) {
      const s = tour?.summit;
      if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.z)) continue;
      // tours that end on the same summit share one label
      let entry = summits.find((c) => Math.hypot(c.x - s.x, c.z - s.z) < 120);
      if (!entry) {
        entry = candidate(`tour:${tour.id}`, 'touren', s.name ?? tour.name, s.ele_m, s.x, s.z, 0);
        entry.tourIds = [];
        summits.push(entry);
      }
      entry.tourIds.push(tour.id);
    }
    link();
    dirty = true;
  }

  /** A tour summit replaces the peak label of the same summit. */
  function link() {
    for (const summit of summits) {
      let best = null, bestD = 200;
      for (const peak of peaks) {
        const d = Math.hypot(peak.x - summit.x, peak.z - summit.z);
        if (d < bestD) { bestD = d; best = peak; }
      }
      summit.peakId = best?.id ?? null;
    }
  }

  function release(id) {
    const entry = active.get(id);
    if (!entry) return;
    clearTimeout(entry.leaving);
    active.delete(id);
    entry.el.className = 'skt-label';
    place(entry.el, -9999, -9999);
    free.push(entry.el);
  }

  function pass(now) {
    const t0 = performance.now();
    const { width, height, exaggeration, eye, distance } = projector;
    // fewer labels far away: a cap on the count and a floor on the peak priority
    const closeness = Math.log(235000 / Math.max(2000, distance)) / Math.log(4);
    const max = Math.round(THREE.MathUtils.clamp(12 + 14 * closeness, 10, 52));
    const prioFloor = THREE.MathUtils.clamp((55 * Math.log(distance / 15000)) / Math.log(235000 / 15000), 0, 55);
    const toursNear = distance < 110000;
    const ceiling = CEILING_M * exaggeration;
    const candidates = [];
    const hiddenPeaks = new Set();

    const add = (c, priority) => {
      const ground = heightAt(c.x, c.z);
      if (!Number.isFinite(ground)) return;
      const s = projector.project(c.x, ground, c.z);
      if (s[2] <= 0 || s[0] < -40 || s[0] > width + 40 || s[1] < 0 || s[1] > height + 60) return;
      const point = [c.x, ground * exaggeration, c.z];
      const test = () => !occluded(heightAt, point, eye, { exaggeration, ceiling, ...SIGHT });
      const sx = s[0], sy = s[1];
      if (priority >= 1000) {
        // the selected label is a filled chip above its point: larger box, no other place
        candidates.push({ id: c.id, x: sx - c.w / 2 - 8, y: sy - GAP - c.h - 12, w: c.w + 16, h: c.h + 12 + GAP * 0.6, priority, cand: c });
        return;
      }
      candidates.push({
        id: c.id, x: sx - c.w / 2, y: sy - GAP - c.h, w: c.w, h: c.h + GAP * 0.6, priority, cand: c, test,
        alt: [
          { x: sx + SIDE - 3, y: sy - c.h / 2, w: c.w + 3 },
          { x: sx - SIDE - c.w, y: sy - c.h / 2, w: c.w + 3 },
          { x: sx - c.w / 2, y: sy - 3, h: c.h + GAP },
          { x: sx + DIAG - 3, y: sy - c.h - 1 },
          { x: sx - DIAG - c.w + 3, y: sy - c.h - 1 },
          { x: sx + DIAG - 3, y: sy + 1 },
          { x: sx - DIAG - c.w + 3, y: sy + 1 },
        ],
      });
    };

    if (kinds.touren) {
      for (const c of summits) {
        const isSelected = selectedTour !== null && c.tourIds.includes(selectedTour);
        if (!isSelected && !toursNear) continue;
        if (c.peakId) hiddenPeaks.add(c.peakId);
        add(c, isSelected ? 1000 : 200 + Math.min(60, c.tourIds.length * 10));
      }
    }
    if (kinds.gipfel) {
      for (const c of peaks) {
        if (c.prio < prioFloor || hiddenPeaks.has(c.id)) continue;
        // the great names keep their place above the tour summits: they orient the whole map
        add(c, c.prio >= 85 ? 300 + c.prio : c.prio);
      }
    }

    // foreign boxes (station pins) get a smaller margin than labels keep among themselves
    const blocked = (blockers?.() ?? []).map((b) => ({ x: b.x + BLOCK_SHRINK, y: b.y + BLOCK_SHRINK, w: Math.max(1, b.w - 2 * BLOCK_SHRINK), h: Math.max(1, b.h - 2 * BLOCK_SHRINK) }));
    const accepted = placeLabels(candidates, { width, height, margin: MARGIN, max, stick: 14, inset: inset ?? undefined, blocked }, shown);

    for (const [id, entry] of active) {
      if (accepted.has(id)) {
        if (entry.leaving) { clearTimeout(entry.leaving); entry.leaving = 0; }
      } else if (!entry.leaving) {
        // fade out, then hand the element back to the pool
        entry.leaving = setTimeout(() => release(id), FADE_MS + 20);
        entry.look = '';
        entry.el.classList.remove('is-on');
      }
    }
    for (const c of candidates) {
      const box = accepted.get(c.id);
      if (!box) continue;
      const isSelected = c.priority >= 1000;
      let entry = active.get(c.id);
      if (!entry) {
        const el = free.pop();
        if (!el) continue; // pool exhausted (labels still fading out): next pass
        el.firstChild.firstChild.textContent = c.cand.name;
        el.firstChild.lastChild.textContent = c.cand.ele;
        entry = { el, cand: c.cand, leaving: 0, look: '' };
        active.set(c.id, entry);
        const s = projector.project(c.cand.x, heightAt(c.cand.x, c.cand.z), c.cand.z);
        place(el, s[0], s[1]);
      }
      const look = `skt-label is-on${c.cand.kind === 'touren' ? ' is-tour' : ''}${isSelected ? ' is-selected' : ''}${SLOT_CLASS[box.slot]}`;
      if (entry.look !== look) {
        entry.look = look;
        entry.el.className = look;
      }
    }
    shown = accepted;
    lastPass = now;
    dirty = false;
    stats.shown = accepted.size;
    stats.candidates = candidates.length;
    stats.pass_ms = performance.now() - t0;
    stats.passes++;
    stats.pass_avg_ms += (stats.pass_ms - stats.pass_avg_ms) / Math.min(stats.passes, 30);
  }

  function move() {
    const t0 = performance.now();
    for (const entry of active.values()) {
      const c = entry.cand;
      const s = projector.project(c.x, heightAt(c.x, c.z), c.z);
      if (s[2] <= 0) place(entry.el, -9999, -9999);
      else place(entry.el, s[0], s[1]);
    }
    stats.move_ms = performance.now() - t0;
    stats.move_avg_ms += (stats.move_ms - stats.move_avg_ms) / 30;
  }

  /** The trailing pass: runs once the timer fires, whatever the clock says. */
  function schedule(ms) {
    if (timer) return;
    timer = setTimeout(() => {
      timer = 0;
      projector.refresh();
      pass(performance.now());
      move();
    }, ms);
  }

  /** Cheap: moves the shown labels; reruns the declutter at most every PASS_MS. Call on camera change. */
  function update() {
    if (!kinds.gipfel && !kinds.touren && !active.size) return;
    const changed = projector.refresh();
    if (!changed && !dirty) return;
    const now = performance.now();
    if (projector.resized || now - lastPass >= PASS_MS) {
      clearTimeout(timer);
      timer = 0;
      pass(now);
    } else schedule(Math.max(16, PASS_MS - (now - lastPass))); // trailing pass once the camera rests
    if (changed) move();
  }

  const offRender = app.onRender(update);

  return {
    setPeaks,
    setTours,
    /** The summit label of this tour is shown first and highlighted. */
    setSelectedTour(id) {
      if (id === selectedTour) return;
      selectedTour = id ?? null;
      dirty = true;
      lastPass = -Infinity; // answer a selection at once
      update();
    },
    /** kind: 'gipfel' (peak names) or 'touren' (tour summit labels). */
    setVisible(kind, on) {
      if (!(kind in kinds) || kinds[kind] === !!on) return;
      kinds[kind] = !!on;
      dirty = true;
      lastPass = -Infinity;
      update();
    },
    /** Screen edges covered by panels, in CSS pixels: { left, top, right, bottom }; labels keep out. */
    setInset(next) {
      inset = next ? { ...next } : null;
      dirty = true;
      update();
    },
    /** fn() -> [{ x, y, w, h }] boxes in CSS pixels that labels must not cover (station chips). */
    setBlockers(fn) {
      blockers = typeof fn === 'function' ? fn : null;
      dirty = true;
    },
    /** Forces a declutter pass at the next update (e.g. after the terrain changed). */
    refresh() {
      dirty = true;
      lastPass = -Infinity;
      update();
    },
    update,
    stats,
    element: layer,
    dispose() {
      offRender();
      clearTimeout(timer);
      for (const entry of active.values()) clearTimeout(entry.leaving);
      projector.dispose();
      layer.remove();
      active.clear();
    },
  };
}
