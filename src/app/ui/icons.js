// Inline icons, drawn on a 16 x 16 grid with currentColor. Decorative: always aria-hidden.

import { s } from './dom.js';

const PATHS = {
  refresh: ['M13.2 8a5.2 5.2 0 1 1-1.6-3.75', 'M13.4 2.2v3h-3'],
  close: ['M3.5 3.5l9 9', 'M12.5 3.5l-9 9'],
  chevron: ['M5.5 3.5L10 8l-4.5 4.5'],
  chevronDown: ['M3.5 6L8 10.5 12.5 6'],
  search: ['M11 11l3 3', 'M7.2 12a4.8 4.8 0 1 1 0-9.6 4.8 4.8 0 0 1 0 9.6z'],
  play: ['M5 3.2v9.6L13 8z'],
  overview: ['M1.5 12.5l4-6 2.6 3.4L10.5 6l4 6.5z'],
  external: ['M9 2.5h4.5V7', 'M13.5 2.5L7.5 8.5', 'M11.5 9.5v4h-9v-9h4'],
  // kinds of tour
  gipfel: ['M1.5 13L8 3l6.5 10z', 'M6.2 5.8L8 7.4l1.8-1.6'],
  rundtour: ['M12.6 9.6A4.9 4.9 0 1 1 12 5', 'M12.6 2.4v3h-3'],
  piste: ['M3 2.5c3 2.5-1 4.5 2 7s-1 3 0 4', 'M9.5 2.5c3 2.5-1 4.5 2 7s-1 3 0 4'],
  station: ['M8 2v12', 'M4.5 5.5h7', 'M8 2l2.5 1.5', 'M5.5 14h5'],
};

const FILLED = new Set(['play']);

/** @param {keyof typeof PATHS} name */
export function icon(name, size = 16) {
  const filled = FILLED.has(name);
  return s('svg', {
    class: `icon icon-${name}`, viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': 'true', focusable: 'false',
    fill: filled ? 'currentColor' : 'none', stroke: filled ? 'none' : 'currentColor', 'stroke-width': 1.5,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  }, (PATHS[name] ?? []).map((d) => s('path', { d })));
}
