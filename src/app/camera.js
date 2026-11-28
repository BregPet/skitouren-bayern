// Camera rig: eased flights between views, framing of boxes and routes, a flight along a tour and
// the opening move. A flight is a "track", a function k (0..1) -> view; the rig plays tracks and
// user input on the controls cancels them.
//
// Views use the form of OVERVIEW in scene.js: { target: [x, y, z], distance, azimuthDeg, pitchDeg,
// fov } in world units (y already multiplied by the vertical exaggeration). Azimuth 0 looks north,
// 90 looks east; pitch is the angle of the view direction below the horizon.
//
// The maths (everything exported besides createCameraRig) is pure and runs in Node.

import { OVERVIEW, viewPosition } from './scene.js';
import { occluded } from '../domain/labels.js';

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, k) => a + (b - a) * k;
const NO_INSET = Object.freeze({ left: 0, top: 0, right: 0, bottom: 0 });

/** Limits of the MapControls in scene.js; views outside would be clamped by controls.update(). */
export const VIEW_LIMITS = Object.freeze({ minDistance: 800, maxDistance: 420000, minPitchDeg: 5.5, maxPitchDeg: 89.5 });

// ---------------------------------------------------------------- easing

/** Cubic ease in and out, 0..1 -> 0..1. */
export const easeInOut = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

/** Constant speed with a soft start and stop over the first and last `a` of the time. */
export function easeEnds(t, a = 0.15) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const v = 1 / (1 - a); // cruise speed
  if (t < a) return (v * t * t) / (2 * a);
  if (t > 1 - a) return 1 - (v * (1 - t) ** 2) / (2 * a);
  return v * (t - a / 2);
}

// ---------------------------------------------------------------- views

const normAz = (deg) => ((deg % 360) + 360) % 360;
/** Signed shortest turn from azimuth a to b, in (-180, 180]. */
export function turn(a, b) {
  const d = (((b - a) % 360) + 360) % 360;
  return d > 180 ? d - 360 : d;
}

/** The view of a camera at `position` that looks at `target`. */
export function viewOf(position, target, fov = OVERVIEW.fov) {
  const dx = position[0] - target[0], dy = position[1] - target[1], dz = position[2] - target[2];
  const distance = Math.hypot(dx, dy, dz);
  return {
    target: [target[0], target[1], target[2]],
    distance,
    azimuthDeg: normAz(Math.atan2(-dx, dz) * R2D),
    pitchDeg: Math.asin(clamp(dy / (distance || 1), -1, 1)) * R2D,
    fov,
  };
}

/** A complete view; missing fields are taken from `base`. */
export function fullView(view, base = OVERVIEW) {
  return {
    target: [...(view.target ?? base.target)],
    distance: view.distance ?? base.distance,
    azimuthDeg: view.azimuthDeg ?? base.azimuthDeg,
    pitchDeg: view.pitchDeg ?? base.pitchDeg,
    fov: view.fov ?? base.fov,
  };
}

/** Unit vectors of a view: forward (view direction), right and up. */
export function viewBasis({ azimuthDeg = 0, pitchDeg = 45 }) {
  const az = azimuthDeg * D2R, p = pitchDeg * D2R;
  const sa = Math.sin(az), ca = Math.cos(az), sp = Math.sin(p), cp = Math.cos(p);
  return { forward: [cp * sa, -sp, -cp * ca], right: [ca, 0, sa], up: [sa * sp, cp, -ca * sp] };
}

/**
 * Interpolates two views: target, pitch and field of view linearly, the azimuth along the shorter
 * arc and the distance geometrically (a zoom feels even that way).
 */
export function mixView(a, b, k) {
  return {
    target: [lerp(a.target[0], b.target[0], k), lerp(a.target[1], b.target[1], k), lerp(a.target[2], b.target[2], k)],
    distance: Math.exp(lerp(Math.log(a.distance), Math.log(b.distance), k)),
    azimuthDeg: a.azimuthDeg + turn(a.azimuthDeg, b.azimuthDeg) * k,
    pitchDeg: lerp(a.pitchDeg, b.pitchDeg, k),
    fov: lerp(a.fov ?? OVERVIEW.fov, b.fov ?? OVERVIEW.fov, k),
  };
}

/**
 * Lifts a view until its camera is `clearance` metres above the ground: the pitch rises first,
 * the distance only once the camera is straight above the target.
 * @param {object} view
 * @param {(x:number, z:number) => number} heightAt true metres, NaN outside the model
 * @param {{exaggeration?:number, clearance?:number}} [opts] clearance in world metres
 */
export function clearView(view, heightAt, { exaggeration = 1, clearance = 150 } = {}) {
  let v = view;
  const sinMax = Math.sin(VIEW_LIMITS.maxPitchDeg * D2R);
  for (let i = 0; i < 5; i++) {
    const [cx, cy, cz] = viewPosition(v);
    const ground = heightAt(cx, cz);
    if (!Number.isFinite(ground)) return v; // beside the model: nothing to fly into
    const need = ground * exaggeration + clearance - cy;
    if (need <= 0) return v;
    const rise = cy + need * 1.1 - v.target[1]; // a little more: the ground below the camera changes
    const sin = rise / v.distance;
    v = sin <= sinMax
      ? { ...v, pitchDeg: Math.asin(sin) * R2D }
      : { ...v, pitchDeg: VIEW_LIMITS.maxPitchDeg, distance: rise / sinMax };
  }
  return v;
}

// ---------------------------------------------------------------- framing

const xyz = (p) => (Array.isArray(p) ? p : [p.x, p.y, p.z]);

/**
 * The view that frames a set of world points from a given direction: every point lies inside the
 * free part of the viewport (viewport minus `inset`, shrunk by `padding`) and the points are
 * centred in it. Assumes the optical axis sits in the middle of the free part, which is what the
 * rig's view offset does.
 * @param {Array<{x:number,y:number,z:number}|number[]>} points world positions
 * @param {{azimuthDeg?:number, pitchDeg?:number, fov?:number, padding?:number,
 *   viewport?:{width:number, height:number}, inset?:object, minDistance?:number, maxDistance?:number,
 *   targetY?:number}} [opts] `padding` is the share of the free width and height left empty on each
 *   side; `targetY` fixes the height of the target (default: the lowest point, i.e. the ground)
 */
export function fitView(points, {
  azimuthDeg = 0, pitchDeg = 50, fov = OVERVIEW.fov, padding = 0.08, viewport = { width: 16, height: 9 },
  inset = NO_INSET, minDistance = VIEW_LIMITS.minDistance, maxDistance = VIEW_LIMITS.maxDistance, targetY,
} = {}) {
  const pts = points.map(xyz).filter((p) => p.every(Number.isFinite));
  if (!pts.length) return fullView({ azimuthDeg, pitchDeg, fov });
  const { forward: f, right: r, up: u } = viewBasis({ azimuthDeg, pitchDeg });
  const focal = viewport.height / 2 / Math.tan((fov * D2R) / 2); // pixels
  const freeW = Math.max(40, viewport.width - (inset.left ?? 0) - (inset.right ?? 0));
  const freeH = Math.max(40, viewport.height - (inset.top ?? 0) - (inset.bottom ?? 0));
  const tanH = (freeW / 2) * (1 - 2 * padding) / focal;
  const tanV = (freeH / 2) * (1 - 2 * padding) / focal;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
    minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
    minZ = Math.min(minZ, p[2]); maxZ = Math.max(maxZ, p[2]);
  }
  const target = [(minX + maxX) / 2, targetY ?? minY, (minZ + maxZ) / 2];
  const ground = [Math.sin(azimuthDeg * D2R), 0, -Math.cos(azimuthDeg * D2R)]; // forward on the map
  const lift = Math.max(0.25, Math.sin(pitchDeg * D2R));
  let distance = minDistance;
  for (let pass = 0; pass < 6; pass++) {
    // smallest distance that holds every point
    let d = 0;
    for (const p of pts) {
      const q0 = p[0] - target[0], q1 = p[1] - target[1], q2 = p[2] - target[2];
      const depth = q0 * f[0] + q1 * f[1] + q2 * f[2];
      d = Math.max(d, Math.abs(q0 * r[0] + q2 * r[2]) / tanH - depth, Math.abs(q0 * u[0] + q1 * u[1] + q2 * u[2]) / tanV - depth);
    }
    distance = d;
    // centre: shift the target on the ground by the offset of the projected bounds
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) {
      const q0 = p[0] - target[0], q1 = p[1] - target[1], q2 = p[2] - target[2];
      const w = d + q0 * f[0] + q1 * f[1] + q2 * f[2];
      const sx = (q0 * r[0] + q2 * r[2]) / w, sy = (q0 * u[0] + q1 * u[1] + q2 * u[2]) / w;
      x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
    }
    const cx = ((x0 + x1) / 2) * d, cy = (((y0 + y1) / 2) * d) / lift;
    if (Math.abs(cx) + Math.abs(cy) < d * 1e-4) break;
    // moving the target to the right moves the picture left, moving it forward moves the picture down
    target[0] += r[0] * cx + ground[0] * cy;
    target[2] += r[2] * cx + ground[2] * cy;
  }
  return { target, distance: clamp(distance, minDistance, maxDistance), azimuthDeg: normAz(azimuthDeg), pitchDeg, fov };
}

/** Where a world point lands in a view: offsets from the optical axis in pixels (x right, y up). */
export function projectInView(point, view, viewportHeight) {
  const p = xyz(point);
  const cam = viewPosition(view);
  const { forward: f, right: r, up: u } = viewBasis(view);
  const q0 = p[0] - cam[0], q1 = p[1] - cam[1], q2 = p[2] - cam[2];
  const depth = q0 * f[0] + q1 * f[1] + q2 * f[2];
  const focal = viewportHeight / 2 / Math.tan(((view.fov ?? OVERVIEW.fov) * D2R) / 2);
  return { x: ((q0 * r[0] + q2 * r[2]) / depth) * focal, y: ((q0 * u[0] + q1 * u[1] + q2 * u[2]) / depth) * focal, depth };
}

/** Compass direction (as a view azimuth) from the beginning of a route to its end. */
export function routeAzimuth(points) {
  const pts = points.map(xyz);
  const n = pts.length;
  if (n < 2) return 0;
  let length = 0;
  for (let i = 1; i < n; i++) length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]);
  const first = pts[0], last = pts[n - 1];
  let a, b;
  if (Math.hypot(last[0] - first[0], last[2] - first[2]) < Math.max(300, length * 0.1)) {
    // a round trip: aim from the start at the point furthest away from it
    let far = first, best = 0;
    for (const p of pts) {
      const d = Math.hypot(p[0] - first[0], p[2] - first[2]);
      if (d > best) { best = d; far = p; }
    }
    a = [first[0], first[2]];
    b = [far[0], far[2]];
  } else {
    // the general direction: from the first to the last seventh of the route
    const share = Math.max(1, Math.round(n * 0.15));
    const mean = (list) => list.reduce((s, p) => [s[0] + p[0] / list.length, s[1] + p[2] / list.length], [0, 0]);
    a = mean(pts.slice(0, share));
    b = mean(pts.slice(n - share));
  }
  return normAz(Math.atan2(b[0] - a[0], -(b[1] - a[1])) * R2D);
}

// ---------------------------------------------------------------- tracks

/**
 * Flight from one view to another. Long hops zoom out on the way (so the camera sees where it
 * goes and passes above the relief), and every pose is lifted clear of the ground.
 * @returns {{at:(k:number) => object, seconds:number}}
 */
export function flightTrack(from, to, { heightAt = null, exaggeration = 1, seconds } = {}) {
  const a = fullView(from, from);
  // the flight must not end inside a mountain either
  const b = heightAt ? clearView(fullView(to, from), heightAt, { exaggeration, clearance: 120 }) : fullView(to, from);
  const hop = Math.hypot(b.target[0] - a.target[0], b.target[2] - a.target[2]);
  const far = Math.max(a.distance, b.distance);
  // zoom out to about the length of the hop, but never beyond what the controls allow
  const peak = Math.min(Math.max(far, hop * 0.9), VIEW_LIMITS.maxDistance);
  const bump = peak - far;
  const change = hop / far + Math.abs(Math.log(b.distance / a.distance)) + Math.abs(turn(a.azimuthDeg, b.azimuthDeg)) / 90;
  return {
    seconds: seconds ?? clamp(1.2 + 0.55 * change, 1.4, 4.2),
    at(k) {
      if (k <= 0) return a;
      if (k >= 1) return b;
      const v = mixView(a, b, k);
      if (bump > 0) v.distance += bump * Math.sin(Math.PI * k) ** 2;
      if (!heightAt) return v;
      // the clearance grows in over the first tenth, so a start close to the ground does not jump
      const gate = Math.min(1, k / 0.1);
      return clearView(v, heightAt, { exaggeration, clearance: Math.max(120, v.distance * 0.03 * Math.min(1, (1 - k) / 0.1)) * gate });
    },
  };
}

/** Smooth interpolation through view keyframes [{ t, view }] with t rising from 0 to 1. */
export function keyframeTrack(keys, { seconds = 6 } = {}) {
  const views = keys.map((key) => fullView(key.view));
  // unwrap the azimuth so that the spline takes the turn the keys describe
  const az = views.map((v) => v.azimuthDeg);
  const channel = (pick) => views.map(pick);
  const channels = {
    x: channel((v) => v.target[0]), y: channel((v) => v.target[1]), z: channel((v) => v.target[2]),
    logD: channel((v) => Math.log(v.distance)), az, pitch: channel((v) => v.pitchDeg), fov: channel((v) => v.fov),
  };
  const ts = keys.map((key) => key.t);
  // Catmull-Rom with non-uniform key times (finite-difference tangents), clamped ends
  const sample = (values, t) => {
    let i = 0;
    while (i < ts.length - 2 && t > ts[i + 1]) i++;
    const t0 = ts[i], t1 = ts[i + 1], h = t1 - t0;
    const s = clamp((t - t0) / h, 0, 1);
    const slope = (j) => {
      if (j <= 0) return (values[1] - values[0]) / (ts[1] - ts[0]);
      if (j >= ts.length - 1) return (values[j] - values[j - 1]) / (ts[j] - ts[j - 1]);
      return (values[j + 1] - values[j - 1]) / (ts[j + 1] - ts[j - 1]);
    };
    const m0 = slope(i) * h, m1 = slope(i + 1) * h;
    const s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * values[i] + (s3 - 2 * s2 + s) * m0 + (-2 * s3 + 3 * s2) * values[i + 1] + (s3 - s2) * m1;
  };
  return {
    seconds,
    at(k) {
      if (k <= 0) return views[0];
      if (k >= 1) return views[views.length - 1];
      return {
        target: [sample(channels.x, k), sample(channels.y, k), sample(channels.z, k)],
        distance: Math.exp(sample(channels.logD, k)),
        azimuthDeg: sample(channels.az, k),
        pitchDeg: clamp(sample(channels.pitch, k), VIEW_LIMITS.minPitchDeg, VIEW_LIMITS.maxPitchDeg),
        fov: sample(channels.fov, k),
      };
    },
  };
}

/**
 * The opening move: from a low view across the foreland towards the mountains, around the eastern
 * end of the range (looking along the sunlit faces) into the north-up overview.
 */
export function introTrack({ heightAt = null, exaggeration = 1, end = OVERVIEW, seconds = 9 } = {}) {
  const groundY = (x, z, fallback) => {
    const h = heightAt ? heightAt(x, z) : NaN;
    return Number.isFinite(h) ? h * exaggeration : fallback;
  };
  const front = [-16000, groundY(-16000, 4000, 1200), 4000]; // the mountain front between Loisach and Isar
  const keys = [
    { t: 0, view: { target: front, distance: 33000, azimuthDeg: 180, pitchDeg: 6, fov: end.fov } },
    { t: 0.3, view: { target: [-13000, front[1], 5000], distance: 31000, azimuthDeg: 190, pitchDeg: 8.5, fov: end.fov } },
    { t: 0.68, view: { target: [-2000, front[1] * 0.4, 4500], distance: 120000, azimuthDeg: 292, pitchDeg: 30, fov: end.fov } },
    { t: 1, view: { ...end, azimuthDeg: end.azimuthDeg + 360 } },
  ];
  const track = keyframeTrack(keys, { seconds });
  return {
    seconds,
    at(k) {
      if (k >= 1) return fullView(end);
      const v = track.at(k);
      return heightAt ? clearView(v, heightAt, { exaggeration, clearance: Math.max(250, v.distance * 0.02) }) : v;
    },
  };
}

/** Running mean over a window of 2 * half + 1 samples, edges clamped; applied to plain arrays. */
function smooth(values, half) {
  if (half < 1) return values.slice();
  const n = values.length, out = new Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = i - half; j <= i + half; j++) sum += values[clamp(j, 0, n - 1)];
    out[i] = sum / (2 * half + 1);
  }
  return out;
}

/**
 * A calm chase flight along a route: the camera follows behind and above a smoothed copy of the
 * line, looks ahead in the direction of travel and keeps clear of the ground and of ridges
 * between itself and the route.
 * @param {Array<{x:number,y:number,z:number}>} points world positions from start to end
 * @param {(x:number, z:number) => number} heightAt true metres
 * @param {{exaggeration?:number, distance?:number, pitchDeg?:number, fov?:number, clearance?:number,
 *   lookAhead?:number, seconds?:number, spacing?:number}} [opts]
 * @returns {{at:(k:number) => object, seconds:number, length:number}} `at(k)` with k = share of
 *   the route length
 */
export function followTrack(points, heightAt, {
  exaggeration = 1, distance, pitchDeg = 27, fov = OVERVIEW.fov, clearance = 220, lookAhead = 180, seconds, spacing = 40,
} = {}) {
  const pts = points.map(xyz).filter((p) => p.every(Number.isFinite));
  if (pts.length < 2) {
    const view = fullView({ target: pts[0] ?? [0, 0, 0], distance: distance ?? 2500, pitchDeg, fov });
    return { seconds: 0, length: 0, at: () => view };
  }
  // resample at an even spacing along the map
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]));
  const length = cum[cum.length - 1];
  const n = Math.max(2, Math.ceil(length / spacing) + 1);
  const xs = new Array(n), ys = new Array(n), zs = new Array(n);
  for (let i = 0, j = 0; i < n; i++) {
    const s = (i / (n - 1)) * length;
    while (j < pts.length - 2 && cum[j + 1] < s) j++;
    const k = cum[j + 1] > cum[j] ? (s - cum[j]) / (cum[j + 1] - cum[j]) : 0;
    xs[i] = lerp(pts[j][0], pts[j + 1][0], k);
    ys[i] = lerp(pts[j][1], pts[j + 1][1], k);
    zs[i] = lerp(pts[j][2], pts[j + 1][2], k);
  }
  const step = length / (n - 1);
  const samples = (metres) => Math.max(1, Math.round(metres / step));

  // what the camera looks at: the line without its hairpins
  const soft = samples(140);
  const tx = smooth(smooth(xs, soft), soft), ty = smooth(smooth(ys, soft), soft), tz = smooth(smooth(zs, soft), soft);
  // where the camera sits: behind a much calmer line, so the heading turns slowly
  const calm = samples(clamp(length * 0.12, 350, 900));
  const hx = smooth(smooth(xs, calm), calm), hz = smooth(smooth(zs, calm), calm);
  const heading = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = clamp(i - calm, 0, n - 1), b = clamp(i + calm, 0, n - 1);
    const dx = hx[b] - hx[a], dz = hz[b] - hz[a];
    const az = Math.hypot(dx, dz) > 1 ? Math.atan2(dx, -dz) * R2D : (i > 0 ? heading[i - 1] : 0);
    heading[i] = i > 0 ? heading[i - 1] + turn(heading[i - 1], az) : az; // unwrapped
  }
  const az = smooth(heading, calm);

  const dist = distance ?? clamp(length * 0.45, 1500, 3000);
  const ahead = samples(lookAhead);
  const targetAt = (i) => {
    const j = clamp(i + ahead, 0, n - 1);
    return [tx[j], ty[j], tz[j]];
  };
  // lowest pitch per sample that keeps the camera above the ground with a free view of the route
  const need = new Array(n);
  for (let i = 0; i < n; i++) {
    const target = targetAt(i);
    let pitch = pitchDeg;
    for (; pitch < 80; pitch += 3) {
      const view = { target, distance: dist, azimuthDeg: az[i], pitchDeg: pitch };
      const cam = viewPosition(view);
      const ground = heightAt(cam[0], cam[2]);
      if (Number.isFinite(ground) && ground * exaggeration + clearance > cam[1]) continue;
      if (!occluded(heightAt, target, cam, { exaggeration, range: dist, step: 90, lift: 60 })) break;
    }
    need[i] = pitch;
  }
  // widen every rise (running maximum), then round it off: the smoothed pitch never drops below `need`
  const reach = samples(450);
  const widened = need.map((_, i) => {
    let m = 0;
    for (let j = i - reach; j <= i + reach; j++) m = Math.max(m, need[clamp(j, 0, n - 1)]);
    return m;
  });
  const pitch = smooth(smooth(widened, Math.ceil(reach / 2)), Math.ceil(reach / 2));

  return {
    seconds: seconds ?? clamp(length / 260, 12, 36),
    length,
    at(k) {
      const s = clamp(k, 0, 1) * (n - 1);
      const i = Math.min(n - 2, Math.floor(s)), w = s - i;
      const a = targetAt(i), b = targetAt(i + 1);
      return {
        target: [lerp(a[0], b[0], w), lerp(a[1], b[1], w), lerp(a[2], b[2], w)],
        distance: dist,
        azimuthDeg: lerp(az[i], az[i + 1], w),
        pitchDeg: lerp(pitch[i], pitch[i + 1], w),
        fov,
      };
    },
  };
}

// ---------------------------------------------------------------- rig

/**
 * @param {object} app from createScene
 * @param {{heightAt:(x:number, z:number) => number, reducedMotion?:boolean}} opts `heightAt` in true
 *   metres (model frame); `reducedMotion` overrides the system setting (tests)
 */
export function createCameraRig(app, { heightAt, reducedMotion } = {}) {
  const { camera, controls } = app;
  const dom = app.renderer.domElement;
  const ground = heightAt ?? (() => NaN);
  const reduced = () => reducedMotion ?? (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const size = () => ({ width: dom.clientWidth || innerWidth, height: dom.clientHeight || innerHeight });

  let inset = { ...NO_INSET };
  let flight = null; // { track, seconds, t, ease, resolve, insetFrom, insetTo }

  /**
   * Shifts the picture so that the optical axis sits in the middle of the area the panels leave
   * free. The view offset renders a window of a larger virtual image; the camera's aspect must
   * be that image's, and the zoom keeps the scale of the picture unchanged. This owns
   * camera.aspect (scene.js resets it on resize; the listener below runs after that one).
   */
  function applyInset() {
    const { width, height } = size();
    const { left, top, right, bottom } = inset;
    if (left + top + right + bottom < 0.5) {
      if (camera.view?.enabled) camera.clearViewOffset();
      camera.zoom = 1;
      camera.aspect = width / height;
    } else {
      const fullW = width + left + right, fullH = height + top + bottom;
      camera.aspect = fullW / fullH;
      camera.zoom = height / fullH;
      camera.setViewOffset(fullW, fullH, right, bottom, width, height);
    }
    camera.updateProjectionMatrix();
    app.invalidate();
  }
  const onResize = () => applyInset();
  addEventListener('resize', onResize);

  function apply(view) {
    const d = clamp(view.distance, VIEW_LIMITS.minDistance, VIEW_LIMITS.maxDistance);
    const p = clamp(view.pitchDeg, VIEW_LIMITS.minPitchDeg, VIEW_LIMITS.maxPitchDeg);
    controls.target.fromArray(view.target);
    camera.position.fromArray(viewPosition({ ...view, distance: d, pitchDeg: p }));
    if (view.fov && view.fov !== camera.fov) {
      camera.fov = view.fov;
      camera.updateProjectionMatrix();
    }
    camera.lookAt(controls.target);
    app.invalidate();
  }

  function getView() {
    return viewOf(camera.position.toArray(), controls.target.toArray(), camera.fov);
  }

  function finish(completed) {
    const f = flight;
    if (!f) return;
    flight = null;
    f.resolve(completed);
  }

  /** Plays a track; resolves true when it ran to its end, false when it was cancelled. */
  function play(track, { seconds = track.seconds, ease = easeInOut, inset: toInset = null } = {}) {
    finish(false);
    const insetTo = toInset ? { ...NO_INSET, ...toInset } : null;
    if (reduced() || !(seconds > 0)) {
      if (insetTo) { inset = insetTo; applyInset(); }
      apply(track.at(1));
      controls.update();
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      flight = { track, seconds, t: 0, ease, resolve, insetFrom: { ...inset }, insetTo };
      app.invalidate();
    });
  }

  const offFrame = app.onFrame((dt) => {
    const f = flight;
    if (!f) return false;
    f.t = Math.min(1, f.t + dt / f.seconds);
    const k = f.ease(f.t);
    if (f.insetTo) {
      for (const side of ['left', 'top', 'right', 'bottom']) inset[side] = lerp(f.insetFrom[side], f.insetTo[side], k);
      applyInset();
    }
    apply(f.track.at(k));
    if (f.t >= 1) finish(true);
    return true;
  });

  // Any input on the controls takes over: the flight stops where it is and the same gesture
  // already moves the camera (the controls stay enabled during a flight).
  const cancel = () => finish(false);
  const onKey = (event) => { if (event.key === 'Escape') cancel(); };
  dom.addEventListener('pointerdown', cancel, { capture: true });
  dom.addEventListener('wheel', cancel, { capture: true, passive: true });
  dom.addEventListener('touchstart', cancel, { capture: true, passive: true });
  addEventListener('keydown', onKey);

  const trackOpts = () => ({ heightAt: ground, exaggeration: app.exaggeration });

  /** Frame for world points; opts as fitView plus `inset` (defaults to the current one). */
  function frame(points, opts = {}) {
    const usedInset = opts.inset ? { ...NO_INSET, ...opts.inset } : inset;
    return fitView(points, { fov: camera.fov, ...opts, viewport: size(), inset: usedInset });
  }

  /** World points on the ground of a box (a 7 x 7 sample of the surface). */
  function boxPoints({ x0, z0, x1, z1 }) {
    const points = [];
    for (let j = 0; j <= 6; j++) {
      for (let i = 0; i <= 6; i++) {
        const x = lerp(x0, x1, i / 6), z = lerp(z0, z1, j / 6);
        const h = ground(x, z);
        points.push([x, (Number.isFinite(h) ? h : 0) * app.exaggeration, z]);
      }
    }
    return points;
  }

  function flyTo(view, seconds) {
    const to = fullView(view, getView());
    return play(flightTrack(getView(), to, { ...trackOpts(), seconds }), {});
  }

  function flyWithInset(view, { seconds, inset: toInset } = {}) {
    return play(flightTrack(getView(), view, { ...trackOpts(), seconds }), { inset: toInset });
  }

  let along = null;

  const rig = {
    /** Eased flight to a view (missing fields keep their current value). Promise<boolean>: true = arrived. */
    flyTo,
    /**
     * Frames a box of model coordinates { x0, z0, x1, z1 }.
     * opts: { azimuthDeg = 0, pitchDeg = 50, padding = 0.08, seconds, inset: { left, top, right, bottom } }.
     * The inset (CSS pixels covered by panels) stays in force until another one is given.
     */
    flyToBox(box, opts = {}) {
      return flyWithInset(frame(boxPoints(box), opts), opts);
    },
    /**
     * Frames world points (a route). Without `azimuthDeg` the camera looks in the direction of
     * travel, i.e. from the start up to the summit.
     */
    flyToPoints(points, opts = {}) {
      return flyWithInset(rig.viewOfRoute(points, opts), opts);
    },
    /** The view flyToPoints flies to. */
    viewOfRoute(points, opts = {}) {
      return frame(points, { azimuthDeg: routeAzimuth(points), pitchDeg: 38, padding: 0.14, minDistance: 2600, ...opts });
    },
    /** The view flyToBox flies to. */
    viewOfBox(box, opts = {}) {
      return frame(boxPoints(box), opts);
    },
    /**
     * Flight along a route from start to end, then out to a view of the whole route.
     * opts: followTrack options plus { inset, endView }. Returns { stop(), done: Promise<boolean> }.
     */
    flyAlong(points, opts = {}) {
      along?.stop();
      const end = opts.endView ?? rig.viewOfRoute(points, opts.inset ? { inset: opts.inset } : {});
      let stopped = false;
      const handle = {
        stop() {
          if (stopped) return;
          stopped = true;
          finish(false);
        },
        done: null,
      };
      handle.done = (async () => {
        if (reduced()) {
          await play({ at: () => end, seconds: 0 }, { inset: opts.inset });
          return true;
        }
        const track = followTrack(points, ground, { exaggeration: app.exaggeration, fov: camera.fov, ...opts });
        const steps = [
          () => play(flightTrack(getView(), track.at(0), { ...trackOpts(), seconds: opts.approachSeconds }), { inset: opts.inset }),
          () => play(track, { ease: easeEnds }),
          () => play(flightTrack(getView(), end, { ...trackOpts(), seconds: opts.leaveSeconds ?? 2.8 }), {}),
        ];
        for (const step of steps) {
          if (stopped || !(await step())) { stopped = true; return false; }
        }
        stopped = true;
        return true;
      })();
      along = handle;
      return handle;
    },
    /** The opening move into `end` (default: the overview). Promise<boolean>. */
    intro({ end = OVERVIEW, seconds = 9 } = {}) {
      const track = introTrack({ ...trackOpts(), end, seconds });
      if (!reduced()) apply(track.at(0));
      return play(track, { ease: (t) => easeEnds(t, 0.3) });
    },
    /** Cancels the running flight. */
    stop() {
      along?.stop();
      finish(false);
    },
    get isFlying() {
      return flight !== null;
    },
    getView,
    /** Jumps to a view without a flight. */
    setView(view) {
      rig.stop();
      apply(fullView(view, getView()));
      controls.update();
    },
    /** Panel insets in CSS pixels: { left, top, right, bottom }. */
    get inset() {
      return { ...inset };
    },
    setInset(next) {
      inset = { ...NO_INSET, ...next };
      applyInset();
    },
    /** Tracks for test hooks: pose one with setView(track.at(k)). */
    tracks: {
      intro: (opts = {}) => introTrack({ ...trackOpts(), ...opts }),
      along: (points, opts = {}) => followTrack(points, ground, { exaggeration: app.exaggeration, fov: camera.fov, ...opts }),
      to: (view, opts = {}) => flightTrack(getView(), fullView(view, getView()), { ...trackOpts(), ...opts }),
    },
    dispose() {
      rig.stop();
      offFrame();
      removeEventListener('resize', onResize);
      removeEventListener('keydown', onKey);
      dom.removeEventListener('pointerdown', cancel, { capture: true });
      dom.removeEventListener('wheel', cancel, { capture: true });
      dom.removeEventListener('touchstart', cancel, { capture: true });
      if (camera.view?.enabled) camera.clearViewOffset();
      camera.zoom = 1;
    },
  };
  return rig;
}
