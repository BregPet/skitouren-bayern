// Snow stations as slim pins on the terrain: a foot on the ground, a stem and a chip with the
// measured snow depth in cm. Stations are the primary snow display of the app, so every station
// with a reading gets at least a dot in the colour of its depth class; the declutter decides
// which ones carry a chip. Stations without a depth reading are quiet grey dots.
//
// DOM like the labels (the layer is click-through, so the map controls keep every gesture);
// hover and click are found by a hit test on the pointer position.

import { declutter, occluded } from '../domain/labels.js';
import { SNOW_COLORS, snowClass } from '../domain/classify.js';
import { createLayer, createProjector, injectStyle, place, textWidth, SIGHT } from './labels.js';

const PASS_MS = 140;
const FADE_MS = 180;
const STEM = 15;          // pixels from the foot to the lower edge of the chip
const CHIP_H = 17;
const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const VALUE_FONT = `700 11.5px ${FONT}`;
const UNIT_FONT = `500 8.5px ${FONT}`;
/** A reading older than this is drawn as stale. */
const STALE_H = 6;
const CEILING_M = 3100;

// chip colours per snow class 0..6: no snow is a warm neutral, then the snow palette
const CHIP_BG = ['#efe9dc', ...SNOW_COLORS];
const CHIP_FG = ['#5b5140', '#1c3350', '#1c3350', '#16304f', '#0f2a4a', '#ffffff', '#ffffff'];

const CSS = /* css */ `
.skt-pins { z-index: 3; }
.skt-on-pin canvas { cursor: pointer !important; } /* the map controls write an inline cursor */
.skt-pin { position: absolute; left: 0; top: 0; width: 0; height: 0; opacity: 0; will-change: transform, opacity;
  transition: opacity ${FADE_MS}ms ease; font-family: ${FONT}; --bg: #efe9dc; --fg: #1c3350; }
.skt-pin.is-on { opacity: 1; }
.skt-pin__foot { position: absolute; left: -3.5px; top: -3.5px; width: 7px; height: 7px; border-radius: 50%; box-sizing: border-box;
  background: var(--bg); border: 1.5px solid #1f2d3d; box-shadow: 0 0 0 1px rgb(255 255 255 / 0.75); transition: transform ${FADE_MS}ms ease; }
.skt-pin__stem { position: absolute; left: -0.75px; bottom: 2px; width: 1.5px; height: ${STEM}px; background: #1f2d3d;
  box-shadow: 0 0 0 0.75px rgb(255 255 255 / 0.7); transform-origin: 50% 100%; transform: scaleY(0); transition: transform ${FADE_MS}ms ease; }
.skt-pin__chip { position: absolute; left: 0; bottom: ${STEM}px; height: ${CHIP_H}px; padding: 0 5px; box-sizing: border-box; border-radius: 5px;
  display: flex; align-items: baseline; gap: 1.5px; white-space: nowrap; line-height: ${CHIP_H - 1}px;
  background: var(--bg); color: var(--fg); border: 1px solid rgb(22 38 58 / 0.78);
  box-shadow: 0 1px 3px rgb(10 20 35 / 0.35); transform-origin: 50% 100%; transform: translateX(-50%) scale(0.4); opacity: 0;
  transition: transform ${FADE_MS}ms ease, opacity ${FADE_MS}ms ease; }
.skt-pin__chip b { font: ${VALUE_FONT}; font-variant-numeric: tabular-nums; }
.skt-pin__chip span { font: ${UNIT_FONT}; opacity: 0.8; }
.skt-pin.is-chip .skt-pin__chip { transform: translateX(-50%) scale(1); opacity: 1; }
.skt-pin.is-chip .skt-pin__stem { transform: scaleY(1); }
.skt-pin.is-chip .skt-pin__foot { transform: scale(0.72); background: #1f2d3d; }
.skt-pin.is-none .skt-pin__foot { left: -2.5px; top: -2.5px; width: 5px; height: 5px; background: #8d98a5; border: 1px solid rgb(255 255 255 / 0.85); box-shadow: none; }
.skt-pin.is-stale .skt-pin__chip { border-style: dashed; color: color-mix(in srgb, var(--fg) 62%, var(--bg)); }
.skt-pin__name { position: absolute; left: 0; bottom: ${STEM + CHIP_H + 4}px; transform: translateX(-50%) translateY(3px); padding: 2px 6px; border-radius: 4px;
  background: rgb(18 28 42 / 0.9); color: #fff; font: 500 11px ${FONT}; white-space: nowrap; opacity: 0;
  transition: opacity 120ms ease, transform 120ms ease; }
.skt-pin:not(.is-chip) .skt-pin__name { bottom: 9px; }
.skt-pin.is-hover, .skt-pin.is-selected { z-index: 5; }
.skt-pin.is-hover .skt-pin__name, .skt-pin.is-selected .skt-pin__name { opacity: 1; transform: translateX(-50%); }
.skt-pin.is-hover .skt-pin__chip { transform: translateX(-50%) scale(1.12); box-shadow: 0 2px 7px rgb(10 20 35 / 0.45); }
.skt-pin.is-selected .skt-pin__chip { transform: translateX(-50%) scale(1.18); background: #14263c; color: #fff; border-color: #fff;
  box-shadow: 0 0 0 2px #14263c, 0 3px 10px rgb(10 20 35 / 0.5); }
.skt-pin.is-selected .skt-pin__stem { width: 2.5px; left: -1.25px; }
.skt-pin.is-selected .skt-pin__foot { transform: scale(1.15); background: #14263c; }
@media (prefers-reduced-motion: reduce) { .skt-pin, .skt-pin * { transition: none !important; } }
`;

/**
 * @param {object} app from createScene
 * @param {HTMLElement} container positioned element that holds the canvas
 * @param {{heightAt:(x:number, z:number) => number, units?:{cm:string, m:string}}} opts
 */
export function createStationPins(app, container, { heightAt, units = { cm: 'cm', m: 'm' } } = {}) {
  injectStyle('skt-pins-style', CSS);
  const layer = createLayer(container, 'skt-pins');
  const projector = createProjector(app);
  const dom = app.renderer.domElement;

  let items = [];              // { id, station, x, z, ele, hasDepth, cls, w, text, base }
  const byId = new Map();
  const active = new Map();    // id -> { el, item, mode: 'chip' | 'dot', leaving, sx, sy }
  const free = [];
  let visible = true;
  let selected = null;
  let hovered = null;
  let dirty = true;
  let lastPass = -Infinity;
  let timer = 0;
  let levels = new Map();      // id -> 'chip' | 'dot' of the last pass
  const listeners = new Set();
  const changeListeners = new Set();
  const stats = { chips: 0, dots: 0, pass_ms: 0, pass_avg_ms: 0, move_ms: 0, move_avg_ms: 0, passes: 0 };

  function create() {
    const el = document.createElement('div');
    el.className = 'skt-pin';
    el.innerHTML = '<i class="skt-pin__foot"></i><i class="skt-pin__stem"></i><div class="skt-pin__chip"><b></b><span></span></div><div class="skt-pin__name"></div>';
    place(el, -9999, -9999);
    layer.appendChild(el);
    return el;
  }
  // a stock of elements that already sit in the document: a pin taken from it can fade in at once
  for (let i = 0; i < 64; i++) free.push(create());

  function setStations(stations) {
    items = [];
    byId.clear();
    for (const station of stations ?? []) {
      if (!station || !Number.isFinite(station.x) || !Number.isFinite(station.z)) continue;
      const hasDepth = Number.isFinite(station.hs_cm);
      const text = hasDepth ? String(Math.round(station.hs_cm)) : '';
      const stale = !(station.age_h <= STALE_H);
      const item = {
        id: station.id, station, x: station.x, z: station.z, ele: station.ele_m, hasDepth, text, stale,
        cls: hasDepth ? snowClass(station.hs_cm) : 0,
        w: hasDepth ? Math.ceil(textWidth(VALUE_FONT, text) + textWidth(UNIT_FONT, units.cm) + 13.5) : 0,
        // stations inside Bavaria first, then deep snow, fresh readings before stale ones
        base: (station.regionId ? 100 : 0) + (hasDepth ? Math.min(60, station.hs_cm * 0.3) : -200) - (stale ? 40 : 0),
        title: Number.isFinite(station.ele_m) ? `${station.name} · ${Math.round(station.ele_m)} ${units.m}` : station.name,
      };
      items.push(item);
      byId.set(item.id, item);
    }
    for (const id of [...active.keys()]) release(id);
    levels = new Map();
    if (selected !== null && !byId.has(selected)) selected = null;
    hovered = null;
    dirty = true;
    lastPass = -Infinity;
    update();
    app.invalidate();
  }

  function release(id) {
    const entry = active.get(id);
    if (!entry) return;
    clearTimeout(entry.leaving);
    active.delete(id);
    entry.el.className = 'skt-pin';
    place(entry.el, -9999, -9999);
    free.push(entry.el);
  }

  const groundOf = (item) => {
    const h = heightAt(item.x, item.z);
    return Number.isFinite(h) ? h : Number.isFinite(item.ele) ? item.ele : NaN;
  };

  function classes(entry) {
    const { item, mode } = entry;
    entry.el.className = `skt-pin${entry.leaving ? '' : ' is-on'}${mode === 'chip' ? ' is-chip' : ''}${item.hasDepth ? '' : ' is-none'}`
      + `${item.stale && item.hasDepth ? ' is-stale' : ''}${item.id === hovered ? ' is-hover' : ''}${item.id === selected ? ' is-selected' : ''}`;
  }

  function pass(now) {
    const t0 = performance.now();
    const { width, height, exaggeration, eye, distance } = projector;
    const ceiling = CEILING_M * exaggeration;
    const prevChips = new Set(), prevDots = new Set();
    for (const [id, level] of levels) (level === 'chip' ? prevChips : prevDots).add(id);

    const chipCands = [], dotCands = [], screen = new Map();
    if (visible) {
      for (const item of items) {
        const ground = groundOf(item);
        if (!Number.isFinite(ground)) continue;
        const s = projector.project(item.x, ground, item.z);
        if (s[2] <= 0 || s[0] < -30 || s[0] > width + 30 || s[1] < -10 || s[1] > height + 40) continue;
        const sx = s[0], sy = s[1];
        screen.set(item.id, [sx, sy]);
        const point = [item.x, ground * exaggeration, item.z];
        const special = item.id === selected ? 1000 : item.id === hovered ? 500 : 0;
        const test = special ? undefined : () => !occluded(heightAt, point, eye, { exaggeration, ceiling, ...SIGHT });
        if (item.hasDepth) {
          chipCands.push({ id: item.id, x: sx - item.w / 2, y: sy - STEM - CHIP_H, w: item.w, h: CHIP_H + STEM * 0.5, priority: item.base + special, test });
        }
        // without a reading: only a quiet dot, and only from regional scale inwards
        if (item.hasDepth || distance < 130000 || special) {
          dotCands.push({ id: item.id, x: sx - 4.5, y: sy - 4.5, w: 9, h: 9, priority: item.base + special, test });
        }
      }
    }
    const view = { width, height, stick: 25 };
    // fewer chips far away (the stations inside Bavaria come first); every other reading stays a dot
    const closeness = Math.log(235000 / Math.max(2000, distance)) / Math.log(4);
    const chipMax = Math.round(Math.min(90, Math.max(28, 28 + 24 * closeness)));
    const chips = declutter(chipCands, { ...view, margin: 4, max: chipMax }, prevChips);
    const chipBoxes = chipCands.filter((c) => chips.has(c.id)).map((c) => ({ x: c.x, y: c.y, w: c.w, h: CHIP_H + STEM + 3 }));
    const dots = declutter(dotCands.filter((c) => !chips.has(c.id)), { ...view, margin: 2, max: 220, blocked: chipBoxes }, prevDots);

    const before = levels;
    levels = new Map();
    for (const id of chips) levels.set(id, 'chip');
    for (const id of dots) levels.set(id, 'dot');
    let changed = before.size !== levels.size;
    for (const [id, level] of levels) if (before.get(id) !== level) { changed = true; break; }

    for (const [id, entry] of active) {
      if (levels.has(id) || entry.leaving) continue;
      // fade out, then hand the element back to the stock
      entry.leaving = setTimeout(() => release(id), FADE_MS + 20);
      classes(entry);
    }
    for (const [id, mode] of levels) {
      const item = byId.get(id);
      let entry = active.get(id);
      if (!entry) {
        const stocked = free.pop();
        const el = stocked ?? create();
        el.className = 'skt-pin';
        el.style.setProperty('--bg', item.hasDepth ? CHIP_BG[item.cls] : '#8d98a5');
        el.style.setProperty('--fg', CHIP_FG[item.cls]);
        el.children[2].firstChild.textContent = item.text;
        el.children[2].lastChild.textContent = item.hasDepth ? units.cm : '';
        el.children[3].textContent = item.title;
        const [sx, sy] = screen.get(id);
        place(el, sx, sy);
        entry = { el, item, mode: null, leaving: 0, sx, sy, fresh: !stocked };
        active.set(id, entry);
      }
      if (entry.mode !== mode || entry.leaving) {
        entry.mode = mode;
        clearTimeout(entry.leaving);
        entry.leaving = 0;
        if (entry.fresh) {
          // a new element needs one frame in its start state before it can fade in
          entry.fresh = false;
          requestAnimationFrame(() => { if (active.get(id) === entry) classes(entry); });
        } else classes(entry);
      }
    }
    lastPass = now;
    dirty = false;
    stats.chips = chips.size;
    stats.dots = dots.size;
    stats.pass_ms = performance.now() - t0;
    stats.passes++;
    stats.pass_avg_ms += (stats.pass_ms - stats.pass_avg_ms) / Math.min(stats.passes, 30);
    if (changed) for (const fn of changeListeners) fn();
  }

  function move() {
    const t0 = performance.now();
    for (const entry of active.values()) {
      const s = projector.project(entry.item.x, groundOf(entry.item), entry.item.z);
      if (s[2] <= 0) { entry.sx = entry.sy = -9999; }
      else { entry.sx = s[0]; entry.sy = s[1]; }
      place(entry.el, entry.sx, entry.sy);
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
      move();
      pass(performance.now());
    }, ms);
  }

  /** Moves the shown pins; reruns the declutter at most every PASS_MS. Runs after every rendered frame. */
  function update() {
    if (!visible && !active.size) return;
    const changed = projector.refresh();
    if (!changed && !dirty) return;
    // move first: a pass tells its listeners, and they read the positions (rects) of the pins
    if (changed) move();
    const now = performance.now();
    if (projector.resized || now - lastPass >= PASS_MS) {
      clearTimeout(timer);
      timer = 0;
      pass(now);
    } else schedule(Math.max(16, PASS_MS - (now - lastPass)));
  }

  /** Id of the station whose pin is under a pointer position (client coordinates), or null. */
  function pick(clientX, clientY) {
    if (!visible) return null;
    const rect = dom.getBoundingClientRect();
    const px = clientX - rect.left, py = clientY - rect.top;
    let best = null, bestD = Infinity;
    for (const [id, entry] of active) {
      if (entry.leaving) continue;
      const dx = px - entry.sx, dy = py - entry.sy;
      let d = Math.hypot(dx, dy);                       // the foot
      if (d > 9) d = Infinity;
      if (entry.mode === 'chip') {
        const half = entry.item.w / 2 + 3;
        // chip and stem as one upright box above the foot
        if (Math.abs(dx) <= half && dy <= 2 && dy >= -(STEM + CHIP_H + 3)) d = Math.min(d, Math.abs(dx) * 0.2);
      }
      if (id === selected) d -= 0.5;
      if (d < bestD) { bestD = d; best = id; }
    }
    return best;
  }

  function setHover(id) {
    if (id === hovered) return;
    const before = active.get(hovered), after = active.get(id);
    hovered = id;
    if (before) classes(before);
    if (after) classes(after);
    dirty = true; // a hovered dot grows into a chip
    schedule(60);
  }

  function setSelected(id) {
    const next = id !== null && id !== undefined && byId.has(id) ? id : null;
    if (next === selected) return;
    const before = active.get(selected), after = active.get(next);
    selected = next;
    if (before) classes(before);
    if (after) classes(after);
    dirty = true;
    lastPass = -Infinity;
    update();
  }

  // ---- pointer: hover and click without taking events from the map controls
  let pointer = null;      // last position, handled once per frame
  let down = null;
  const onMove = (event) => { if (event.pointerType !== 'touch') pointer = [event.clientX, event.clientY]; };
  const onLeave = () => { pointer = null; setHover(null); cursor(false); };
  const onDown = (event) => { down = { x: event.clientX, y: event.clientY, t: performance.now(), id: event.pointerId }; };
  const onUp = (event) => {
    const start = down;
    down = null;
    if (!start || start.id !== event.pointerId || event.button > 0) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5 || performance.now() - start.t > 600) return;
    const id = pick(event.clientX, event.clientY);
    if (id === null) return;
    setSelected(id);
    for (const fn of listeners) fn(byId.get(id).station);
  };
  let pointing = false;
  function cursor(on) {
    if (on === pointing) return;
    pointing = on;
    container.classList.toggle('skt-on-pin', on); // a class, so other hover handlers can add their own
  }
  dom.addEventListener('pointermove', onMove);
  dom.addEventListener('pointerleave', onLeave);
  dom.addEventListener('pointerdown', onDown);
  dom.addEventListener('pointerup', onUp);

  const offFrame = app.onFrame(() => {
    if (pointer && visible && !down) {
      const id = pick(pointer[0], pointer[1]);
      setHover(id);
      cursor(id !== null);
      pointer = null;
    }
    return false;
  });
  const offRender = app.onRender(update);

  return {
    /** Station[] from normalizeStations (see CONTRACT.md). */
    setStations,
    setVisible(on) {
      if (visible === !!on) return;
      visible = !!on;
      if (!visible) { setHover(null); cursor(false); }
      dirty = true;
      lastPass = -Infinity;
      update();
    },
    setSelected,
    /** Hover state of a pin (the pointer sets it by itself; this is for lists that mirror the map). */
    setHover(id) {
      setHover(id !== null && id !== undefined && byId.has(id) ? id : null);
    },
    /** fn(station) when a pin is clicked (the pin is selected first). Returns an unsubscribe function. */
    onSelect(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    pick,
    /** What the pins cover on screen: chip, stem and foot of each as [{ x, y, w, h }] in CSS pixels (for the label declutter). */
    rects() {
      const out = [];
      for (const entry of active.values()) {
        if (entry.leaving) continue;
        if (entry.mode === 'chip') {
          out.push({ x: entry.sx - entry.item.w / 2, y: entry.sy - STEM - CHIP_H, w: entry.item.w, h: CHIP_H });
          out.push({ x: entry.sx - 1.5, y: entry.sy - STEM, w: 3, h: STEM });
        }
        out.push({ x: entry.sx - 4, y: entry.sy - 4, w: 8, h: 8 });
      }
      return out;
    },
    /** fn() after a pass changed which pins are shown or how. Returns an unsubscribe function. */
    onChange(fn) {
      changeListeners.add(fn);
      return () => changeListeners.delete(fn);
    },
    get selected() {
      return selected;
    },
    get hovered() {
      return hovered;
    },
    update,
    stats,
    element: layer,
    dispose() {
      offFrame();
      offRender();
      clearTimeout(timer);
      for (const entry of active.values()) clearTimeout(entry.leaving);
      dom.removeEventListener('pointermove', onMove);
      dom.removeEventListener('pointerleave', onLeave);
      dom.removeEventListener('pointerdown', onDown);
      dom.removeEventListener('pointerup', onUp);
      cursor(false);
      projector.dispose();
      layer.remove();
      active.clear();
    },
  };
}
