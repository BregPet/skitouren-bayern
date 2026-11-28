// Tour lines on the terrain: all tours as one instanced fat-line draw call, the selected tour as
// a second one on top (thicker, with a flow in the direction of ascent) and start/summit markers.
//
// The lines are not three's Line2: one draw call has to carry per-tour state (dimmed, hovered),
// two widths (routes and their variants), dashes for piste tours and translucent dimming without
// dark dots at the joints. So this is its own instanced quad strip with mitred joins, built on
// the same idea (screen-space extrusion in the vertex shader).
//
// Draping: every line is resampled along the surface given by `heightAt` and stays exactly on
// it. Instead of lifting the line off the ground, the vertex shader pulls only its depth value
// towards the camera, by a few line widths measured in pixels at that depth. The line therefore
// neither floats (no parallax) nor sinks into a slope, at any zoom.

import * as THREE from 'three';
import { toModel } from '../geo/mercator.js';
import { occluded } from '../domain/labels.js';

/** One hue family (purple) that the danger scale, the snow tint and the steepness colours do not use. */
export const TOUR_COLORS = Object.freeze({
  line: '#8f1fc4',      // routes
  variant: '#b77ad6',   // variants of a route: paler
  hover: '#b43cf0',
  selected: '#a312e6',
  flow: '#f6e3ff',      // the light that runs up the selected route
  casing: '#ffffff',
  marker: '#7a14ad',
});

/** Widths in CSS pixels: core line plus a casing on each side. */
export const TOUR_WIDTHS = Object.freeze({
  line: { core: 2.6, casing: 1.0 },
  variant: { core: 1.5, casing: 0.7 },
  selected: { core: 4.6, casing: 1.5 },
  selectedVariant: { core: 2.6, casing: 1.1 },
  hoverScale: 1.4,
});

const OPACITY = { idle: 1, dimmed: 0.34, filtered: 0.1 };
const PICK_TOLERANCE_PX = 11;
const STYLE_VARIANT = 1, STYLE_PISTE = 2;

/**
 * Resamples a map line onto a surface. Samples every `step` metres and adds points wherever the
 * surface leaves the straight chord between two samples (ridges, gullies, the creases between the
 * triangles of the mesh), so the line never cuts through the ground; samples that lie on the
 * chord of their neighbours are dropped again.
 * @param {Array<[number, number]>} xz points [x, z] in model metres
 * @param {(x:number, z:number) => number} heightAt true metres, NaN outside
 * @param {{step?:number, tolerance?:number, minStep?:number}} [opts] `tolerance`: largest distance
 *   in metres between the line and the surface; `minStep`: shortest piece the refinement produces
 * @returns {Float32Array} x, y, z, distance along the line (true metres) per point
 */
export function drapeLine(xz, heightAt, { step = 20, tolerance = 0.3, minStep = 1.5 } = {}) {
  const dense = [];
  let lastY = NaN;
  const sample = (x, z) => {
    const y = heightAt(x, z);
    if (Number.isFinite(y)) lastY = y;
    return lastY;
  };
  // adds the points strictly between a and b that the surface asks for
  const refine = (ax, ay, az, bx, by, bz, depth) => {
    if (depth > 6 || Math.hypot(bx - ax, bz - az) < minStep * 2) return;
    const mx = (ax + bx) / 2, mz = (az + bz) / 2;
    const my = sample(mx, mz);
    // three probes: a single crease shows at the middle, two opposite ones at the quarters
    const bent = Math.abs(my - (ay + by) / 2) > tolerance / 2
      || Math.abs(sample(ax + (bx - ax) / 4, az + (bz - az) / 4) - (ay * 3 + by) / 4) > tolerance / 2
      || Math.abs(sample(ax + ((bx - ax) * 3) / 4, az + ((bz - az) * 3) / 4) - (ay + by * 3) / 4) > tolerance / 2;
    if (!bent) return;
    refine(ax, ay, az, mx, my, mz, depth + 1);
    dense.push(mx, my, mz);
    refine(mx, my, mz, bx, by, bz, depth + 1);
  };
  // the first valid height stands in for a start outside the surface
  for (let i = 0; i < xz.length && !Number.isFinite(lastY); i++) lastY = heightAt(xz[i][0], xz[i][1]);
  if (!Number.isFinite(lastY)) lastY = 0;
  let px = 0, py = 0, pz = 0;
  for (let i = 0; i < xz.length; i++) {
    const [x, z] = xz[i];
    if (i > 0) {
      const ax = px, az = pz;
      const n = Math.max(1, Math.ceil(Math.hypot(x - ax, z - az) / step));
      for (let k = 1; k <= n; k++) {
        const bx = k === n ? x : ax + ((x - ax) * k) / n, bz = k === n ? z : az + ((z - az) * k) / n;
        const by = sample(bx, bz);
        refine(px, py, pz, bx, by, bz, 0);
        dense.push(bx, by, bz);
        px = bx; py = by; pz = bz;
      }
    } else {
      px = x; pz = z; py = sample(x, z);
      dense.push(px, py, pz);
    }
  }

  // Drop samples that lie on the chord of their neighbours (the surface is made of flat
  // triangles, so most do). Greedy: extend the chord while every skipped sample stays on it.
  const count = dense.length / 3;
  const keep = [0];
  const deviation = (a, b, p) => {
    const ax = dense[a * 3], ay = dense[a * 3 + 1], az = dense[a * 3 + 2];
    const dx = dense[b * 3] - ax, dy = dense[b * 3 + 1] - ay, dz = dense[b * 3 + 2] - az;
    const qx = dense[p * 3] - ax, qy = dense[p * 3 + 1] - ay, qz = dense[p * 3 + 2] - az;
    const len2 = dx * dx + dy * dy + dz * dz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, (qx * dx + qy * dy + qz * dz) / len2)) : 0;
    return Math.hypot(qx - dx * t, qy - dy * t, qz - dz * t);
  };
  let anchor = 0;
  while (anchor < count - 1) {
    let end = anchor + 1;
    extend: while (end < count - 1 && end - anchor < 32) {
      for (let p = anchor + 1; p <= end; p++) if (deviation(anchor, end + 1, p) > tolerance / 2) break extend;
      end++;
    }
    keep.push(end);
    anchor = end;
  }
  const out = new Float32Array(keep.length * 4);
  let dist = 0;
  for (let k = 0; k < keep.length; k++) {
    const i = keep[k] * 3;
    if (k > 0) {
      const j = keep[k - 1] * 3;
      dist += Math.hypot(dense[i] - dense[j], dense[i + 1] - dense[j + 1], dense[i + 2] - dense[j + 2]);
    }
    out.set([dense[i], dense[i + 1], dense[i + 2], dist], k * 4);
  }
  return out;
}

// ---------------------------------------------------------------- shaders

const LINE_VERTEX = /* glsl */ `
uniform vec2 uResolution;     // drawing buffer, device pixels
uniform float uPixelRatio;
uniform sampler2D uState;     // one texel per tour: r = opacity, g = hover
uniform float uWidthScale;    // lines get a little thinner far away
uniform float uEmphasis;      // overlay: 0..1, how far the selected look has grown in
uniform float uOverlay;       // 0 = all tours, 1 = the selected tour on top
uniform vec4 uWidths;         // core half width of route, variant; casing of route, variant (CSS px)
uniform vec4 uSelWidths;      // the same for the selected tour
uniform float uHoverScale;
uniform vec3 uBias;           // depth bias: pixels, pixels per half width, minimum in world metres
uniform float uDashPx;

attribute vec3 iPrev;
attribute vec4 iStart;        // xyz, distance along the line
attribute vec4 iEnd;
attribute vec3 iNext;
attribute vec4 iInfo;         // tour index, style bits, line key, layer (0 casing, 1 core)
attribute float iKeyEnd;

varying float vSide;
varying float vDist;
varying vec3 vWidth;          // half width incl. 1 px for anti-aliasing, layer, style
varying vec2 vState;          // opacity, hover
flat varying float vPeriod;

void main() {
  mat4 mvp = projectionMatrix * modelViewMatrix;
  vec4 c0 = mvp * vec4(iPrev, 1.0);
  vec4 c1 = mvp * vec4(iStart.xyz, 1.0);
  vec4 c2 = mvp * vec4(iEnd.xyz, 1.0);
  vec4 c3 = mvp * vec4(iNext, 1.0);
  float d1 = iStart.w, d2 = iEnd.w;
  float n1 = c1.z + c1.w, n2 = c2.z + c2.w;        // > 0 in front of the near plane

  // the window slides over all points of all lines: skip the joints between two lines
  bool dead = iInfo.z != iKeyEnd || distance(iStart.xyz, iEnd.xyz) < 1e-3 || (n1 <= 0.0 && n2 <= 0.0);
  vec4 state = texelFetch(uState, ivec2(int(iInfo.x + 0.5), 0), 0);
  if (dead || state.r < 0.004) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vSide = 0.0; vDist = 0.0; vWidth = vec3(1.0); vState = vec2(0.0); vPeriod = 1.0;
    return;
  }

  bool hasPrev = distance(iPrev, iStart.xyz) > 1e-3;
  bool hasNext = distance(iNext, iEnd.xyz) > 1e-3;
  // cut the segment at the near plane, and the neighbours that only give the join direction
  if (n1 < 0.0) { float t = n1 / (n1 - n2); c1 = mix(c1, c2, t); d1 = mix(d1, d2, t); hasPrev = false; }
  else if (n2 < 0.0) { float t = n2 / (n2 - n1); c2 = mix(c2, c1, t); d2 = mix(d2, d1, t); hasNext = false; }
  if (hasPrev) { float n0 = c0.z + c0.w; if (n0 < 0.0) c0 = mix(c0, c1, n0 / (n0 - (c1.z + c1.w))); }
  if (hasNext) { float n3 = c3.z + c3.w; if (n3 < 0.0) c3 = mix(c3, c2, n3 / (n3 - (c2.z + c2.w))); }

  vec2 halfRes = 0.5 * uResolution;
  vec2 s1 = c1.xy / c1.w * halfRes;
  vec2 s2 = c2.xy / c2.w * halfRes;
  vec2 seg = s2 - s1;
  float segLen = length(seg);
  vec2 dir = segLen > 1e-4 ? seg / segLen : vec2(1.0, 0.0);
  bool atEnd = position.y > 0.5;
  vec2 other = dir;                                // direction of the neighbouring segment
  if (atEnd && hasNext) { vec2 q = c3.xy / c3.w * halfRes - s2; float l = length(q); if (l > 1e-4) other = q / l; }
  if (!atEnd && hasPrev) { vec2 q = s1 - c0.xy / c0.w * halfRes; float l = length(q); if (l > 1e-4) other = q / l; }

  // mitre: both segments of a join use the same corner points, so the strip has no gaps and no
  // overlaps (translucent lines would show overlaps as dots). Sharp turns are cut at twice the width.
  // The casing of all lines comes first in the buffer and the cores after it (iInfo.w), so a
  // casing never paints over a core, however the lines cross or crumple far away.
  vec2 tangent = dir + other;
  float tl = length(tangent);
  tangent = tl > 1e-3 ? tangent / tl : dir;
  vec2 mitre = vec2(-tangent.y, tangent.x);
  float cosHalf = max(dot(mitre, vec2(-dir.y, dir.x)), 0.5);

  float variant = mod(iInfo.y, 2.0);
  vec2 idle = mix(uWidths.xz, uWidths.yw, variant) * uWidthScale * (1.0 + (uHoverScale - 1.0) * state.g);
  vec2 picked = mix(uSelWidths.xz, uSelWidths.yw, variant);
  vec2 w = mix(idle, picked, uOverlay * uEmphasis) * uPixelRatio;   // core half width, casing
  float halfWidth = w.x + (1.0 - iInfo.w) * w.y + 1.0;

  vec4 c = atEnd ? c2 : c1;
  vec2 s = (atEnd ? s2 : s1) + mitre * (position.x * halfWidth / cosHalf);

  // depth only: as if the point were closer by a few line widths (in pixels at its depth)
  float metresPerPixel = c.w * 2.0 / (projectionMatrix[1][1] * uResolution.y);
  // (the same for casing and core, so both vanish behind a ridge at the same place)
  float pull = max((uBias.x + uBias.y * (w.x + w.y + 1.0)) * metresPerPixel, uBias.z);
  float wNear = max(c.w - pull, c.w * 0.5);
  float zNdc = (projectionMatrix[2][2] * -wNear + projectionMatrix[3][2]) / wNear;
  gl_Position = vec4(s / halfRes * c.w, zNdc * c.w, c.w);

  vSide = position.x;
  vDist = atEnd ? d2 : d1;
  vWidth = vec3(halfWidth, iInfo.w, iInfo.y);
  vState = state.rg;
  // dash length: a power of two in metres that is about uDashPx on screen (constant per segment)
  float mpp1 = c1.w * 2.0 / (projectionMatrix[1][1] * uResolution.y);
  vPeriod = exp2(floor(log2(max(uDashPx * uPixelRatio * mpp1, 1e-3)) + 0.5));
}
`;

const LINE_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uVariantColor;
uniform vec3 uHoverColor;
uniform vec3 uSelectedColor;
uniform vec3 uFlowColor;
uniform vec3 uCasingColor;
uniform float uCasing;        // casing opacity (fades a little far away)
uniform float uOpacity;
uniform float uEmphasis;
uniform float uOverlay;
uniform float uTime;
uniform vec3 uFlow;           // period in metres, blend towards the next octave, strength

varying float vSide;
varying float vDist;
varying vec3 vWidth;
varying vec2 vState;
flat varying float vPeriod;

// a soft light with a sharp front that travels towards larger x
float pulse(float x) {
  float p = fract(x);
  return smoothstep(0.30, 0.86, p) * (1.0 - smoothstep(0.86, 1.0, p));
}

void main() {
  float px = abs(vSide) * vWidth.x;                       // device pixels from the centre line
  float alpha = clamp(vWidth.x - px, 0.0, 1.0);           // one pixel of anti-aliasing at the rim
  float core = vWidth.y;
  float variant = mod(vWidth.z, 2.0);
  float piste = step(1.5, vWidth.z);

  vec3 color = uCasingColor;
  if (core > 0.5) {
    color = mix(uColor, uVariantColor, variant);
    color = mix(color, uHoverColor, vState.y * (1.0 - uOverlay));
    color = mix(color, uSelectedColor, uOverlay * uEmphasis * (1.0 - 0.45 * variant));
    if (uFlow.z > 0.0) {
      // chevron-shaped light running up the route; two octaves blended so that zooming is smooth
      float lead = abs(vSide) * 0.09;
      float a = pulse(vDist / uFlow.x + lead - uTime);
      float b = pulse(vDist / (2.0 * uFlow.x) + lead - uTime);
      color = mix(color, uFlowColor, mix(a, b, uFlow.y) * uFlow.z * uEmphasis);
    }
  } else {
    alpha *= mix(0.92, 0.7, variant) * uCasing;
  }
  if (piste > 0.5) {
    // dashes for routes along groomed runs; the casing reaches a little beyond each dash
    float x = vDist / vPeriod;
    float tri = abs(fract(x) - 0.5) * 2.0;                // 0 in the middle of a dash, 1 in the gap
    float soft = fwidth(x) * 2.0;
    float duty = mix(0.68, 0.6, core);
    alpha *= 1.0 - smoothstep(duty - soft, duty + soft, tri);
  }
  alpha *= vState.x * uOpacity;
  if (alpha < 0.003) discard;
  gl_FragColor = vec4(color, alpha);
  #include <colorspace_fragment>
}
`;

const MARKER_VERTEX = /* glsl */ `
uniform vec2 uResolution;
uniform float uPixelRatio;
uniform sampler2D uState;
uniform float uSelected;      // tour index or -1
uniform float uEmphasis;
uniform vec3 uBias;
attribute vec2 aInfo;         // tour index, kind (0 start, 1 summit)
varying float vKind;
varying float vSize;
void main() {
  vec4 c = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vec4 state = texelFetch(uState, ivec2(int(aInfo.x + 0.5), 0), 0);
  float picked = abs(aInfo.x - uSelected) < 0.5 ? uEmphasis : 0.0;
  float size = max(picked * mix(13.0, 19.0, aInfo.y), state.g * state.r * mix(8.0, 11.0, aInfo.y)) * uPixelRatio;
  if (size < 1.5 || c.w <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 1.0;
    vKind = 0.0; vSize = 1.0;
    return;
  }
  float metresPerPixel = c.w * 2.0 / (projectionMatrix[1][1] * uResolution.y);
  float pull = max((uBias.x + uBias.y * size) * metresPerPixel, uBias.z);
  float wNear = max(c.w - pull, c.w * 0.5);
  float zNdc = (projectionMatrix[2][2] * -wNear + projectionMatrix[3][2]) / wNear;
  gl_Position = vec4(c.xy, zNdc * c.w, c.w);
  gl_PointSize = size + 2.0;
  vKind = aInfo.y;
  vSize = size + 2.0;
}
`;

const MARKER_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uCasingColor;
varying float vKind;
varying float vSize;
float triangle(vec2 p, float r) {
  const float k = 1.7320508;
  p.x = abs(p.x) - r;
  p.y = p.y + r / k;
  if (p.x + k * p.y > 0.0) p = vec2(p.x - k * p.y, -k * p.x - p.y) / 2.0;
  p.x -= clamp(p.x, -2.0 * r, 0.0);
  return -length(p) * sign(p.y);
}
void main() {
  vec2 p = (gl_PointCoord * 2.0 - 1.0) * vec2(1.0, -1.0) * vSize * 0.5;   // device pixels from the centre
  float r = vSize * 0.5 - 1.0;
  float d;        // signed distance to the outline of the marker
  vec3 color;
  if (vKind < 0.5) {
    // start: a ring
    d = length(p) - r;
    float ring = smoothstep(r * 0.36 - 0.6, r * 0.36 + 0.6, length(p)) * (1.0 - smoothstep(r * 0.74 - 0.6, r * 0.74 + 0.6, length(p)));
    color = mix(uCasingColor, uColor, ring);
  } else {
    // summit: a filled triangle with a light edge
    vec2 q = p + vec2(0.0, r * 0.14);
    d = triangle(q, r * 0.78) - r * 0.08;
    float fill = 1.0 - smoothstep(-r * 0.2 - 0.6, -r * 0.2 + 0.6, d);
    color = mix(uCasingColor, uColor, fill);
  }
  float alpha = 1.0 - smoothstep(-0.7, 0.7, d);
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(color, alpha);
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------- view

/**
 * @param {object} app from createScene
 * @param {object[]} tours Tour[] (see CONTRACT.md)
 * @param {{heightAt:(x:number, z:number) => number, step?:number, reducedMotion?:boolean, flowFps?:number}} opts
 *   `heightAt`: height of the drawn surface in true metres (model frame)
 */
export function createToursView(app, tours, { heightAt, step = 20, reducedMotion, flowFps = 30 } = {}) {
  const reduced = () => reducedMotion ?? (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const group = new THREE.Group();
  group.name = 'tours';
  app.world.add(group);

  const count = tours.length;
  const indexOf = new Map(tours.map((tour, i) => [tour.id, i]));

  // per-tour state, eased towards its target and written into a texture the shaders read
  const stateData = new Uint8Array(Math.max(1, count) * 4);
  const stateTexture = new THREE.DataTexture(stateData, Math.max(1, count), 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  stateTexture.magFilter = stateTexture.minFilter = THREE.NearestFilter;
  stateTexture.generateMipmaps = false;
  const opacity = new Float32Array(count).fill(OPACITY.idle);
  const opacityTarget = new Float32Array(count).fill(OPACITY.idle);
  const hover = new Float32Array(count);
  const hoverTarget = new Float32Array(count);
  function writeState() {
    for (let i = 0; i < count; i++) {
      stateData[i * 4] = Math.round(opacity[i] * 255);
      stateData[i * 4 + 1] = Math.round(hover[i] * 255);
    }
    stateTexture.needsUpdate = true;
  }
  writeState();

  const widths = (a, b) => new THREE.Vector4(a.core / 2, b.core / 2, a.casing, b.casing);
  const shared = {
    uResolution: { value: new THREE.Vector2(1, 1) },
    uPixelRatio: { value: 1 },
    uState: { value: stateTexture },
    uWidthScale: { value: 1 },
    uWidths: { value: widths(TOUR_WIDTHS.line, TOUR_WIDTHS.variant) },
    uSelWidths: { value: widths(TOUR_WIDTHS.selected, TOUR_WIDTHS.selectedVariant) },
    uHoverScale: { value: TOUR_WIDTHS.hoverScale },
    uBias: { value: new THREE.Vector3(6, 3.2, 8) },
    uDashPx: { value: 13 },
    uColor: { value: new THREE.Color(TOUR_COLORS.line) },
    uVariantColor: { value: new THREE.Color(TOUR_COLORS.variant) },
    uHoverColor: { value: new THREE.Color(TOUR_COLORS.hover) },
    uSelectedColor: { value: new THREE.Color(TOUR_COLORS.selected) },
    uFlowColor: { value: new THREE.Color(TOUR_COLORS.flow) },
    uCasingColor: { value: new THREE.Color(TOUR_COLORS.casing) },
    uCasing: { value: 1 },
    uOpacity: { value: 1 },
    uTime: { value: 0 },
  };
  const emphasis = { value: 0 };
  const lineMaterial = (overlay) => new THREE.ShaderMaterial({
    uniforms: {
      ...shared,
      uOverlay: { value: overlay ? 1 : 0 },
      uEmphasis: overlay ? emphasis : { value: 0 },
      uFlow: { value: new THREE.Vector3(400, 0, overlay ? 0.62 : 0) },
    },
    vertexShader: LINE_VERTEX,
    fragmentShader: LINE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
  });
  const baseMaterial = lineMaterial(false);
  const overlayMaterial = lineMaterial(true);
  const markerMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uResolution: shared.uResolution, uPixelRatio: shared.uPixelRatio, uState: shared.uState,
      uSelected: { value: -1 }, uEmphasis: emphasis, uBias: { value: new THREE.Vector3(10, 1.6, 12) },
      uColor: { value: new THREE.Color(TOUR_COLORS.marker) }, uCasingColor: shared.uCasingColor,
    },
    vertexShader: MARKER_VERTEX,
    fragmentShader: MARKER_FRAGMENT,
    transparent: true,
    depthWrite: false,
    depthTest: true,
  });

  // quad: x = side (-1 / +1), y = 0 at the start of the segment, 1 at its end
  const quad = new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0], 3);
  const quadIndex = [0, 1, 2, 2, 1, 3];

  /**
   * Instanced strip for a list of draped lines. Each line is stored with its first and last point
   * doubled: a window of four points then gives every segment its neighbours (a missing neighbour
   * equals the end point), and one instance per window draws the whole set. The lines are written
   * twice, first as casing and then as core, so that the cores always lie on top.
   * @param {Array<{pts:Float32Array, tourIndex:number, style:number}>} lines
   */
  function stripGeometry(lines) {
    let total = 0;
    for (const line of lines) total += line.pts.length / 4 + 2;
    const pointData = new Float32Array(Math.max(4, total * 2) * 4);
    const infoData = new Float32Array(Math.max(4, total * 2) * 4);
    let p = 0, key = 1;
    for (let layer = 0; layer < 2; layer++) {
      for (const line of lines) {
        const n = line.pts.length / 4;
        for (let i = -1; i <= n; i++) {
          const k = Math.max(0, Math.min(n - 1, i)) * 4;
          pointData.set(line.pts.subarray(k, k + 4), p * 4);
          infoData.set([line.tourIndex, line.style, key, layer], p * 4);
          p++;
        }
        key++;
      }
    }
    const points = new THREE.InstancedInterleavedBuffer(pointData, 4);
    const info = new THREE.InstancedInterleavedBuffer(infoData, 4);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', quad);
    geometry.setIndex(quadIndex);
    geometry.setAttribute('iPrev', new THREE.InterleavedBufferAttribute(points, 3, 0));
    geometry.setAttribute('iStart', new THREE.InterleavedBufferAttribute(points, 4, 4));
    geometry.setAttribute('iEnd', new THREE.InterleavedBufferAttribute(points, 4, 8));
    geometry.setAttribute('iNext', new THREE.InterleavedBufferAttribute(points, 3, 12));
    geometry.setAttribute('iInfo', new THREE.InterleavedBufferAttribute(info, 4, 4));
    geometry.setAttribute('iKeyEnd', new THREE.InterleavedBufferAttribute(info, 1, 10));
    geometry.instanceCount = Math.max(0, p - 3);
    return geometry;
  }

  const size = new THREE.Vector2();
  const tmp = new THREE.Vector3();
  let selected = null;   // tour index or null
  let hovered = null;
  let filter = null;     // Set of ids or null
  let visible = true;

  // built by drape(): { lines: [{ pts, variant, tourIndex, style }], sphere, start, summit, box } per tour
  let draped = [];
  let buffers = null;    // { baseMesh, overlayMesh, markers, markerGeometry }
  let surface = heightAt;

  function drape() {
    const t0 = performance.now();
    draped = tours.map((tour) => {
      const lines = [];
      const add = (line, variant) => {
        if (!Array.isArray(line) || line.length < 2) return;
        const pts = drapeLine(line.map(([lon, lat]) => toModel(lon, lat)), surface, { step });
        if (pts.length >= 8) lines.push({ pts, variant });
      };
      add(tour.line, false);
      for (const variant of tour.variants ?? []) add(variant, true);
      return { lines };
    });

    const markerPos = [], markerInfo = [];
    const all = [];
    let points = 0, segments = 0;
    draped.forEach((entry, tourIndex) => {
      const tour = tours[tourIndex];
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const line of entry.lines) {
        const n = line.pts.length / 4;
        line.tourIndex = tourIndex;
        line.style = (line.variant ? STYLE_VARIANT : 0) + (tour.kind === 'piste' ? STYLE_PISTE : 0);
        all.push(line);
        points += n;
        segments += n - 1;
        for (let i = 0; i < n; i++) {
          const x = line.pts[i * 4], y = line.pts[i * 4 + 1], z = line.pts[i * 4 + 2];
          x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
        }
      }
      entry.box = { x0, z0, x1, z1 };
      entry.sphere = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (z0 + z1) / 2, r: Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2 };
      const main = entry.lines.find((line) => !line.variant)?.pts;
      if (main) {
        entry.start = [main[0], main[1], main[2]];
        // summit marker: the point of the route closest to the tour's summit
        let best = main.length / 4 - 1, bestD = Infinity;
        if (tour.summit) {
          for (let i = 0; i < main.length / 4; i++) {
            const d = Math.hypot(main[i * 4] - tour.summit.x, main[i * 4 + 2] - tour.summit.z);
            if (d < bestD) { bestD = d; best = i; }
          }
        }
        entry.summit = [main[best * 4], main[best * 4 + 1], main[best * 4 + 2]];
        markerPos.push(...entry.start, ...entry.summit);
        markerInfo.push(tourIndex, 0, tourIndex, 1);
      }
    });

    disposeBuffers();
    const baseMesh = new THREE.Mesh(stripGeometry(all), baseMaterial);
    baseMesh.name = 'tour lines';
    baseMesh.frustumCulled = false;
    baseMesh.renderOrder = 10;
    baseMesh.onBeforeRender = updateUniforms;
    const overlayMesh = new THREE.Mesh(new THREE.InstancedBufferGeometry(), overlayMaterial);
    overlayMesh.name = 'selected tour';
    overlayMesh.frustumCulled = false;
    overlayMesh.renderOrder = 11;
    overlayMesh.visible = false;
    const markerGeometry = new THREE.BufferGeometry();
    markerGeometry.setAttribute('position', new THREE.Float32BufferAttribute(markerPos, 3));
    markerGeometry.setAttribute('aInfo', new THREE.Float32BufferAttribute(markerInfo, 2));
    const markers = new THREE.Points(markerGeometry, markerMaterial);
    markers.name = 'tour markers';
    markers.frustumCulled = false;
    markers.renderOrder = 12;
    group.add(baseMesh, overlayMesh, markers);
    buffers = { baseMesh, overlayMesh, markers, markerGeometry };
    stats.points = points;
    stats.segments = segments;
    stats.drape_ms = performance.now() - t0;
    if (selected !== null) showOverlay(selected);
    app.invalidate();
  }

  function disposeBuffers() {
    if (!buffers) return;
    group.remove(buffers.baseMesh, buffers.overlayMesh, buffers.markers);
    buffers.baseMesh.geometry.dispose();
    buffers.overlayMesh.geometry.dispose();
    buffers.markerGeometry.dispose();
    buffers = null;
  }

  function showOverlay(tourIndex) {
    const entry = draped[tourIndex];
    buffers.overlayMesh.geometry.dispose();
    buffers.overlayMesh.geometry = stripGeometry(entry.lines);
    buffers.overlayMesh.visible = entry.lines.length > 0;
    markerMaterial.uniforms.uSelected.value = tourIndex;
  }

  /** Camera-dependent uniforms, set once per rendered frame (called by the renderer). */
  function updateUniforms(renderer, scene, camera) {
    renderer.getDrawingBufferSize(size);
    shared.uResolution.value.copy(size);
    shared.uPixelRatio.value = renderer.getPixelRatio();
    const distance = camera.position.distanceTo(app.controls.target);
    // 1.1 at 10 km and closer, 0.8 at 200 km and beyond
    const far = THREE.MathUtils.clamp(Math.log(distance / 10000) / Math.log(20), 0, 1);
    shared.uWidthScale.value = 1.1 - 0.3 * far;
    shared.uCasing.value = 1 - 0.3 * far;
    if (selected !== null) {
      // flow period: about 70 CSS pixels at the distance of the selected tour
      const { x, y, z } = draped[selected].sphere;
      tmp.set(x, y * app.exaggeration, z);
      const metresPerPixel = (camera.position.distanceTo(tmp) * 2) / (camera.projectionMatrix.elements[5] * size.y);
      const octave = Math.log2(Math.max(1e-3, 70 * renderer.getPixelRatio() * metresPerPixel));
      overlayMaterial.uniforms.uFlow.value.set(2 ** Math.floor(octave), octave - Math.floor(octave), 0.62);
    }
  }

  function targets() {
    for (let i = 0; i < count; i++) {
      const hidden = filter !== null && !filter.has(tours[i].id);
      opacityTarget[i] = hidden ? OPACITY.filtered : selected !== null && selected !== i ? OPACITY.dimmed : OPACITY.idle;
      hoverTarget[i] = hovered === i && selected !== i && !hidden ? 1 : 0;
    }
    if (reduced()) settle();
    app.invalidate();
  }

  function settle() {
    opacity.set(opacityTarget);
    hover.set(hoverTarget);
    emphasis.value = selected !== null ? 1 : 0;
    if (selected === null && buffers) buffers.overlayMesh.visible = false;
    writeState();
  }

  let flowClock = 0;
  const offFrame = app.onFrame((dt) => {
    if (!visible || !buffers) return false;
    let moving = false;
    const rate = 1 - Math.exp(-dt * 11);
    for (let i = 0; i < count; i++) {
      for (const [value, target] of [[opacity, opacityTarget], [hover, hoverTarget]]) {
        const delta = target[i] - value[i];
        if (delta === 0) continue;
        value[i] = Math.abs(delta) < 0.004 ? target[i] : value[i] + delta * rate;
        moving = true;
      }
    }
    const grow = selected !== null ? 1 : 0;
    if (emphasis.value !== grow) {
      const delta = grow - emphasis.value;
      emphasis.value = Math.abs(delta) < 0.004 ? grow : emphasis.value + delta * (1 - Math.exp(-dt * 9));
      if (emphasis.value === 0) buffers.overlayMesh.visible = false;
      moving = true;
    }
    if (moving) writeState();
    // the flow redraws the scene at `flowFps`, not at the display rate
    if (selected !== null && !reduced()) {
      flowClock += dt;
      if (flowClock >= 1 / flowFps) {
        shared.uTime.value = (shared.uTime.value + flowClock * 0.42) % 4096;
        flowClock = 0;
        moving = true;
      }
    }
    return moving;
  });

  // ---- picking: distance from the pointer to the projected lines

  const matrix = new THREE.Matrix4();
  const eye = [0, 0, 0];
  function pick(clientX, clientY) {
    if (!visible || !buffers) return null;
    const rect = app.renderer.domElement.getBoundingClientRect();
    const px = clientX - rect.left, py = clientY - rect.top;
    if (px < 0 || py < 0 || px > rect.width || py > rect.height) return null;
    const { camera } = app;
    camera.updateMatrixWorld();
    // model -> clip: the world group is nothing but the vertical exaggeration
    matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).scale(tmp.set(1, app.exaggeration, 1));
    const e = matrix.elements;
    const halfW = rect.width / 2, halfH = rect.height / 2;
    const near = 1; // metres in front of the camera; not camera.near, which scene.js only refreshes when it draws
    const pixelsPerMetre = (e[5] !== 0 ? Math.abs(camera.projectionMatrix.elements[5]) : 1) * halfH;
    const hits = [];
    for (let i = 0; i < count; i++) {
      if (filter !== null && !filter.has(tours[i].id)) continue;
      const entry = draped[i];
      if (!entry.lines.length) continue;
      // reject by the projected bounding sphere
      const s = entry.sphere;
      const w = e[3] * s.x + e[7] * s.y + e[11] * s.z + e[15];
      if (w > near) {
        const sx = ((e[0] * s.x + e[4] * s.y + e[8] * s.z + e[12]) / w + 1) * halfW;
        const sy = (1 - (e[1] * s.x + e[5] * s.y + e[9] * s.z + e[13]) / w) * halfH;
        const radius = (s.r * 1.6 * pixelsPerMetre) / w + PICK_TOLERANCE_PX + 8;
        if (Math.abs(sx - px) > radius || Math.abs(sy - py) > radius) continue;
      } else if (w < -s.r * 2) continue;
      let best = Infinity, bestAt = null;
      for (const line of entry.lines) {
        const pts = line.pts;
        let ax = 0, ay = 0, aw = -1;
        for (let k = 0; k < pts.length; k += 4) {
          const x = pts[k], y = pts[k + 1], z = pts[k + 2];
          const bw = e[3] * x + e[7] * y + e[11] * z + e[15];
          const bx = bw > near ? ((e[0] * x + e[4] * y + e[8] * z + e[12]) / bw + 1) * halfW : 0;
          const by = bw > near ? (1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / bw) * halfH : 0;
          if (k > 0 && aw > near && bw > near) {
            const dx = bx - ax, dy = by - ay;
            const len2 = dx * dx + dy * dy;
            const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
            const d = Math.hypot(px - ax - dx * t, py - ay - dy * t) + (line.variant ? 2 : 0);
            if (d < best) {
              best = d;
              bestAt = [pts[k - 4] + (x - pts[k - 4]) * t, pts[k - 3] + (y - pts[k - 3]) * t, pts[k - 2] + (z - pts[k - 2]) * t];
            }
          }
          ax = bx; ay = by; aw = bw;
        }
      }
      // the selected and the hovered tour are a little easier to hit (they are drawn wider and on top)
      const tolerance = PICK_TOLERANCE_PX + (i === selected ? 3 : i === hovered ? 1.5 : 0);
      if (best <= tolerance) hits.push({ i, d: best - (i === selected ? 3 : 0), at: bestAt });
    }
    if (!hits.length) return null;
    hits.sort((a, b) => a.d - b.d);
    camera.position.toArray(eye);
    const exaggeration = app.exaggeration;
    for (const hit of hits) {
      const world = [hit.at[0], hit.at[1] * exaggeration, hit.at[2]];
      if (!occluded(surface, world, eye, { exaggeration, lift: 40, range: Infinity, grow: 0.03 })) return tours[hit.i].id;
    }
    return null;
  }

  const stats = { points: 0, segments: 0, drape_ms: 0 };
  drape();

  return {
    /** The three.js group (a child of app.world). */
    object: group,
    stats,
    setVisible(on) {
      visible = !!on;
      group.visible = visible;
      app.invalidate();
    },
    /** Selects a tour by id (null clears): thicker, on top, with the flow and its markers; the others dim. */
    setSelected(id) {
      const next = id !== null && id !== undefined && indexOf.has(id) ? indexOf.get(id) : null;
      if (next === selected) return;
      selected = next;
      if (selected !== null) {
        showOverlay(selected);
        emphasis.value = reduced() ? 1 : 0; // grows in from the idle look
      }
      targets();
    },
    setHover(id) {
      const next = id !== null && id !== undefined && indexOf.has(id) ? indexOf.get(id) : null;
      if (next === hovered) return;
      hovered = next;
      targets();
    },
    /** Shows only the tours whose id is in the set (null shows all); the others fade and cannot be picked. */
    setFilter(ids) {
      filter = ids ? new Set(ids) : null;
      targets();
    },
    /** Id of the tour under a pointer position (client coordinates), or null. */
    pick,
    /** Lays every line onto a new surface (call when sharper terrain has arrived). */
    redrape(nextHeightAt, opts = {}) {
      if (nextHeightAt) surface = nextHeightAt;
      if (opts.step) step = opts.step;
      drape();
    },
    /** Draped route of a tour as world points (y multiplied by the exaggeration), start to end. */
    routePoints(id) {
      const main = draped[indexOf.get(id)]?.lines.find((line) => !line.variant)?.pts;
      if (!main) return [];
      const exaggeration = app.exaggeration;
      const out = new Array(main.length / 4);
      for (let i = 0; i < out.length; i++) out[i] = { x: main[i * 4], y: main[i * 4 + 1] * exaggeration, z: main[i * 4 + 2] };
      return out;
    },
    /** Map box { x0, z0, x1, z1 } of a tour with its variants (model metres). */
    bounds(id) {
      const box = draped[indexOf.get(id)]?.box;
      return box ? { ...box } : null;
    },
    get selected() {
      return selected === null ? null : tours[selected].id;
    },
    get hovered() {
      return hovered === null ? null : tours[hovered].id;
    },
    dispose() {
      offFrame();
      disposeBuffers();
      app.world.remove(group);
      baseMaterial.dispose();
      overlayMaterial.dispose();
      markerMaterial.dispose();
      stateTexture.dispose();
      app.invalidate();
    },
  };
}
