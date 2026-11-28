// Class colours and limits for the terrain shader, generated from src/domain/classify.js so the
// legend (HTML) and the model (GLSL) cannot drift apart. No three.js import: plain numbers.

import {
  DANGER_COLORS, SLOPE_COLORS, SLOPE_CLASSES_DEG, SNOW_COLORS, SNOW_CLASSES_CM, PROBLEM_MIN_SLOPE_DEG,
} from '../../domain/classify.js';

/** '#rrggbb' -> [r, g, b] in 0..1, sRGB-encoded. */
export function hexToSrgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255);
}

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** '#rrggbb' -> [r, g, b] in linear sRGB, the space the shader works in. */
export const hexToLinear = (hex) => hexToSrgb(hex).map(toLinear);

/** Danger colours by rating; index 0 (no rating) is black and never drawn. */
export const DANGER_LINEAR = [[0, 0, 0], ...[1, 2, 3, 4, 5].map((r) => hexToLinear(DANGER_COLORS[r]))];
export const SLOPE_LINEAR = SLOPE_COLORS.map(hexToLinear);
export const SNOW_LINEAR = SNOW_COLORS.map(hexToLinear);

const f = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(+v.toFixed(6)));
const vec3 = (rgb) => `vec3(${rgb.map(f).join(', ')})`;
const vec3Array = (name, list) => `const vec3 ${name}[${list.length}] = vec3[${list.length}](${list.map(vec3).join(', ')});`;
const floatArray = (name, list) => `const float ${name}[${list.length}] = float[${list.length}](${list.map(f).join(', ')});`;

export const paletteGlsl = /* glsl */ `
${vec3Array('DANGER_COL', DANGER_LINEAR)}
${vec3Array('SLOPE_COL', SLOPE_LINEAR)}
${floatArray('SLOPE_MIN', SLOPE_CLASSES_DEG)}
${vec3Array('SNOW_COL', SNOW_LINEAR)}
${floatArray('SNOW_MIN', SNOW_CLASSES_CM)}
const float PROBLEM_MIN_STEEP = ${f(PROBLEM_MIN_SLOPE_DEG)};
`;
