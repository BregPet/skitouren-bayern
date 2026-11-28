// Small drawings of the interface: danger tile, aspect rose, elevation profile. They print what the
// view model hands them; no domain logic in here.

import { h, s } from './dom.js';

const DARK_INK = '#10161d';

/** Text colour that stays readable on a danger colour (levels 4 and 5 are dark). */
export const inkOn = (rating) => (rating >= 4 ? '#ffffff' : DARK_INK);

/**
 * Danger tile: the ratings of a region stacked like the mountain itself, highest band on top.
 * @param {{rating:number, color:string|null}[]} marks from the highest elevation down
 */
export function dangerTile(marks, { small = false } = {}) {
  const tile = h('span', { class: `tile${small ? ' tile-s' : ''}`, 'aria-hidden': 'true' });
  fillTile(tile, marks);
  return tile;
}

export function fillTile(tile, marks) {
  const list = marks.length ? marks : [{ rating: 0, color: null }];
  tile.replaceChildren(...list.map((m) => {
    const band = h('span', { class: `tile-band${m.color ? '' : ' tile-none'}`, text: m.rating > 0 ? String(m.rating) : '–' });
    if (m.color) {
      band.style.background = m.color;
      band.style.color = inkOn(m.rating);
    }
    return band;
  }));
  tile.dataset.bands = String(list.length);
}

/** A single rating chip with its number. */
export function dangerChip(markOf) {
  const chip = h('span', { class: `chip${markOf.color ? '' : ' chip-none'}`, text: markOf.rating > 0 ? String(markOf.rating) : '–', 'aria-hidden': 'true' });
  if (markOf.color) {
    chip.style.background = markOf.color;
    chip.style.color = inkOn(markOf.rating);
  }
  return chip;
}

const RAD = Math.PI / 180;
const polar = (r, deg) => [r * Math.sin(deg * RAD), -r * Math.cos(deg * RAD)];
const fix = (v) => Number(v.toFixed(2));

/** Ring segment of sector `i` (0 = north, clockwise) between two radii, with a small gap to its neighbours. */
function sectorPath(i, r0, r1, gapDeg = 3) {
  const a0 = i * 45 - 22.5 + gapDeg / 2;
  const a1 = i * 45 + 22.5 - gapDeg / 2;
  const [x0, y0] = polar(r1, a0);
  const [x1, y1] = polar(r1, a1);
  if (r0 <= 0) return `M0 0L${fix(x0)} ${fix(y0)}A${r1} ${r1} 0 0 1 ${fix(x1)} ${fix(y1)}Z`;
  const [x2, y2] = polar(r0, a1);
  const [x3, y3] = polar(r0, a0);
  return `M${fix(x0)} ${fix(y0)}A${r1} ${r1} 0 0 1 ${fix(x1)} ${fix(y1)}L${fix(x2)} ${fix(y2)}A${r0} ${r0} 0 0 0 ${fix(x3)} ${fix(y3)}Z`;
}

/**
 * Aspect rose, north up.
 * @param {object} rose
 * @param {boolean[]} [rose.problem] sectors the problem names: drawn as the outer ring
 * @param {number[]} [rose.route] share of the route per sector, 0..1 of the largest: drawn as wedges
 * @param {string} label accessible name
 */
export function aspectRose({ problem = null, route = null }, label, size = 56) {
  const svg = s('svg', { class: 'rose', viewBox: '-32 -34 64 66', width: size, height: size, role: 'img', 'aria-label': label });
  // Without a problem the wedges may use the full radius; with one the outer ring belongs to it.
  const reach = problem && route ? 19 : 25;
  for (let i = 0; i < 8; i++) {
    const named = !!problem?.[i];
    if (problem && route) svg.append(s('path', { class: `rose-ring${named ? ' is-on' : ''}`, d: sectorPath(i, 21.5, 25.5) }));
    if (route) {
      const share = Math.max(0, Math.min(1, route[i] ?? 0));
      svg.append(s('path', { class: 'rose-base', d: sectorPath(i, 0, reach, 4) }));
      if (share > 0) svg.append(s('path', { class: `rose-wedge${named || !problem ? ' is-on' : ''}`, d: sectorPath(i, 0, fix(3 + (reach - 3) * Math.sqrt(share)), 4) }));
    } else if (problem) {
      svg.append(s('path', { class: `rose-wedge${named ? ' is-on' : ' is-off'}`, d: sectorPath(i, 5, 25, 4) }));
    }
  }
  svg.append(s('text', { class: 'rose-n', x: 0, y: -27.5, 'text-anchor': 'middle', text: 'N' }));
  return svg;
}

/** Elevation profile from vm.card.profile (see PROFILE_BOX in viewmodel.js). */
export function profileChart(p) {
  const { plot, strip, axisY } = p;
  const svg = s('svg', { class: 'profile', viewBox: `0 0 ${p.width} ${p.height}`, role: 'img', 'aria-label': p.label, preserveAspectRatio: 'xMidYMid meet' });
  const plotW = plot.x1 - plot.x0;
  const plotH = plot.y1 - plot.y0;

  svg.append(s('rect', { class: 'profile-bg', x: plot.x0, y: plot.y0, width: plotW, height: plotH }));
  for (const band of p.bands) {
    svg.append(s('rect', { class: 'profile-band', x: band.x, y: band.y, width: band.w, height: band.h, fill: band.color }));
  }
  for (const tick of p.yTicks) {
    svg.append(s('line', { class: 'profile-grid', x1: plot.x0, x2: plot.x1, y1: tick.y, y2: tick.y }));
    svg.append(s('text', { class: 'profile-tick', x: plot.x0 - 5, y: tick.y + 3, 'text-anchor': 'end', text: tick.label }));
  }
  if (p.area) svg.append(s('path', { class: 'profile-area', d: p.area }));
  for (const line of p.lines) {
    svg.append(s('line', { class: `profile-bound${line.treeline ? ' is-treeline' : ''}`, x1: line.x0, x2: line.x1, y1: line.y, y2: line.y }));
    if (line.label) {
      const above = line.y - plot.y0 > 12;
      svg.append(s('text', { class: 'profile-bound-label', x: line.x0 + 4, y: above ? line.y - 3 : line.y + 9, text: line.label }));
    }
  }
  if (p.line) svg.append(s('path', { class: 'profile-line', d: p.line }));

  // terrain of 30 degrees or more within 100 m of the track
  svg.append(s('rect', { class: 'profile-strip', x: plot.x0, y: strip.y, width: plotW, height: strip.h }));
  for (const seg of p.steep) svg.append(s('rect', { x: seg.x, y: strip.y, width: Math.max(seg.w, 0.6), height: strip.h, fill: seg.color }));

  for (const tick of p.xTicks) {
    const anchor = tick.x <= plot.x0 + 1 ? 'start' : tick.x >= plot.x1 - 1 ? 'end' : 'middle';
    svg.append(s('text', { class: 'profile-tick', x: tick.x, y: axisY, 'text-anchor': anchor, text: tick.label }));
  }
  if (p.summit) {
    const right = p.summit.x > plot.x0 + plotW * 0.6;
    const labelY = Math.max(plot.y0 + 8, p.summit.y - 6);
    svg.append(s('circle', { class: 'profile-summit', cx: p.summit.x, cy: p.summit.y, r: 2.6 }));
    svg.append(s('text', {
      class: 'profile-summit-label', x: p.summit.x + (right ? -5 : 5), y: labelY, 'text-anchor': right ? 'end' : 'start', text: p.summit.label,
    }));
  }
  return svg;
}
