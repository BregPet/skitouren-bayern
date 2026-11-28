import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OVERVIEW, viewPosition } from '../src/app/scene.js';
import {
  easeInOut, easeEnds, turn, viewOf, viewBasis, mixView, clearView, fitView, projectInView, routeAzimuth,
  flightTrack, keyframeTrack, introTrack, followTrack, VIEW_LIMITS,
} from '../src/app/camera.js';

const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b} (eps ${eps})`);
const VIEWPORT = { width: 1440, height: 900 };

// ---------------------------------------------------------------- easing

for (const [name, ease] of [['easeInOut', easeInOut], ['easeEnds', easeEnds]]) {
  test(`${name} runs from 0 to 1 without ever going back`, () => {
    assert.equal(ease(0), 0);
    assert.equal(ease(1), 1);
    assert.equal(ease(-1), 0);
    assert.equal(ease(2), 1);
    let last = 0;
    for (let i = 1; i <= 200; i++) {
      const v = ease(i / 200);
      assert.ok(v >= last, `${name} falls at ${i / 200}`);
      last = v;
    }
    close(ease(0.5), 0.5, 1e-9, 'symmetric');
  });
}

test('easeEnds starts and stops gently and cruises at constant speed in between', () => {
  const speed = (t) => (easeEnds(t + 1e-4) - easeEnds(t - 1e-4)) / 2e-4;
  assert.ok(speed(0.01) < 0.2 * speed(0.5));
  assert.ok(speed(0.99) < 0.2 * speed(0.5));
  close(speed(0.3), speed(0.7), 1e-6, 'cruise');
});

// ---------------------------------------------------------------- views

test('viewOf inverts viewPosition', () => {
  for (const view of [
    OVERVIEW,
    { target: [12000, 1800, -3000], distance: 5200, azimuthDeg: 250, pitchDeg: 31, fov: 35 },
    { target: [-70000, 900, 20000], distance: 900, azimuthDeg: 0.5, pitchDeg: 88, fov: 40 },
    { target: [0, 0, 0], distance: 40000, azimuthDeg: 180, pitchDeg: 6, fov: 35 },
  ]) {
    const back = viewOf(viewPosition(view), view.target, view.fov);
    close(back.distance, view.distance, 1e-6, 'distance');
    close(turn(back.azimuthDeg, view.azimuthDeg), 0, 1e-6, 'azimuth');
    close(back.pitchDeg, view.pitchDeg, 1e-6, 'pitch');
    assert.deepEqual(back.target, [...view.target]);
    assert.equal(back.fov, view.fov);
  }
});

test('the basis of a view matches the conventions of scene.js', () => {
  const north = viewBasis({ azimuthDeg: 0, pitchDeg: 0 });
  assert.deepEqual(north.forward.map((v) => Math.round(v * 1e9) / 1e9 + 0), [0, 0, -1]); // north is -z
  assert.deepEqual(north.right.map((v) => Math.round(v * 1e9) / 1e9 + 0), [1, 0, 0]);    // east to the right
  const east = viewBasis({ azimuthDeg: 90, pitchDeg: 0 });
  close(east.forward[0], 1, 1e-9);
  const down = viewBasis({ azimuthDeg: 0, pitchDeg: 90 });
  close(down.forward[1], -1, 1e-9);
  close(down.up[2], -1, 1e-9, 'north is up on the screen when looking straight down');
  // forward points from the camera to the target
  const view = { target: [5, 6, 7], distance: 100, azimuthDeg: 33, pitchDeg: 20 };
  const cam = viewPosition(view);
  const f = viewBasis(view).forward;
  for (let i = 0; i < 3; i++) close(cam[i] + f[i] * 100, view.target[i], 1e-9);
});

test('turn is the signed shortest way round', () => {
  assert.equal(turn(350, 10), 20);
  assert.equal(turn(10, 350), -20);
  assert.equal(turn(0, 180), 180);
  assert.equal(turn(90, 90), 0);
  assert.equal(turn(720, 90), 90);
});

test('mixView takes the short way round and zooms geometrically', () => {
  const a = { target: [0, 0, 0], distance: 1000, azimuthDeg: 350, pitchDeg: 20, fov: 30 };
  const b = { target: [100, 10, -50], distance: 100000, azimuthDeg: 10, pitchDeg: 60, fov: 40 };
  const mid = mixView(a, b, 0.5);
  close(mid.azimuthDeg, 360, 1e-9, 'through north, not through south');
  close(mid.distance, 10000, 1e-6, 'geometric mean');
  assert.deepEqual(mid.target, [50, 5, -25]);
  assert.equal(mid.pitchDeg, 40);
  assert.equal(mid.fov, 35);
  assert.deepEqual(mixView(a, b, 0).target, [0, 0, 0]);
  close(mixView(a, b, 1).distance, 100000, 1e-6);
});

// ---------------------------------------------------------------- clearance

/** A north-south ridge 2,000 m high at x = 0, falling by 0.5 m per metre to a plain at 600 m. */
const ridge = (x) => Math.max(600, 2000 - Math.abs(x) * 0.5);

test('clearView leaves a camera in free air alone', () => {
  const view = { target: [0, 2000, 0], distance: 20000, azimuthDeg: 0, pitchDeg: 45, fov: 35 };
  assert.equal(clearView(view, ridge, { clearance: 200 }), view);
});

test('clearView lifts a camera that would sit inside the mountain', () => {
  // looking east at a point in the plain west of the ridge... from the other side, low: the camera is inside
  const view = { target: [3000, 600, 0], distance: 3200, azimuthDeg: 90, pitchDeg: 6, fov: 35 };
  const cam = viewPosition(view);
  assert.ok(cam[1] < ridge(cam[0]) + 200, 'the test view starts below the surface');
  const out = clearView(view, ridge, { clearance: 200 });
  const lifted = viewPosition(out);
  assert.ok(lifted[1] >= ridge(lifted[0]) + 200 - 1, `camera at ${lifted[1].toFixed(0)}, ground ${ridge(lifted[0]).toFixed(0)}`);
  assert.deepEqual(out.target, view.target);
  assert.equal(out.azimuthDeg, 90);
  assert.ok(out.pitchDeg > view.pitchDeg);
});

test('clearView respects the exaggeration and backs off when the pitch alone is not enough', () => {
  const tall = () => 3000;
  const view = { target: [0, 100, 0], distance: 1000, azimuthDeg: 0, pitchDeg: 30, fov: 35 };
  const out = clearView(view, tall, { exaggeration: 1.5, clearance: 100 });
  const cam = viewPosition(out);
  assert.ok(cam[1] >= 4600 - 1, `camera at ${cam[1]}`);
  assert.ok(out.distance > 1000 && out.pitchDeg <= VIEW_LIMITS.maxPitchDeg);
  // outside the model (NaN) there is nothing to hit
  assert.equal(clearView(view, () => NaN), view);
});

// ---------------------------------------------------------------- framing

/** Largest overshoot of the points beyond the free rectangle, as a share of its half size. */
function frameUse(points, view, { viewport = VIEWPORT, inset = {} } = {}) {
  const halfW = (viewport.width - (inset.left ?? 0) - (inset.right ?? 0)) / 2;
  const halfH = (viewport.height - (inset.top ?? 0) - (inset.bottom ?? 0)) / 2;
  let useX = 0, useY = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of points) {
    const s = projectInView(p, view, viewport.height);
    assert.ok(s.depth > 0, 'point in front of the camera');
    useX = Math.max(useX, Math.abs(s.x) / halfW);
    useY = Math.max(useY, Math.abs(s.y) / halfH);
    minX = Math.min(minX, s.x); maxX = Math.max(maxX, s.x); minY = Math.min(minY, s.y); maxY = Math.max(maxY, s.y);
  }
  return { useX, useY, offX: (minX + maxX) / 2 / halfW, offY: (minY + maxY) / 2 / halfH };
}

const terrainBox = (x0, z0, x1, z1) => {
  const points = [];
  for (let i = 0; i <= 5; i++) for (let j = 0; j <= 5; j++) {
    const x = x0 + ((x1 - x0) * i) / 5, z = z0 + ((z1 - z0) * j) / 5;
    points.push([x, 800 + 1500 * Math.abs(Math.sin(x / 3000) * Math.cos(z / 2500)), z]);
  }
  return points;
};

test('fitView frames every point, tightly and centred', () => {
  const points = terrainBox(20000, -8000, 52000, 6000);
  for (const dir of [{ azimuthDeg: 0, pitchDeg: 50 }, { azimuthDeg: 135, pitchDeg: 30 }, { azimuthDeg: 290, pitchDeg: 75 }, { azimuthDeg: 20, pitchDeg: 12 }]) {
    const view = fitView(points, { ...dir, viewport: VIEWPORT, padding: 0.1 });
    const use = frameUse(points, view);
    assert.ok(use.useX <= 0.8 + 1e-3 && use.useY <= 0.8 + 1e-3, `inside the padded frame at ${JSON.stringify(dir)}: ${use.useX.toFixed(3)} / ${use.useY.toFixed(3)}`);
    assert.ok(Math.max(use.useX, use.useY) > 0.77, `tight at ${JSON.stringify(dir)}: ${use.useX.toFixed(3)} / ${use.useY.toFixed(3)}`);
    assert.ok(Math.abs(use.offX) < 0.03 && Math.abs(use.offY) < 0.03, `centred at ${JSON.stringify(dir)}: ${use.offX.toFixed(3)} / ${use.offY.toFixed(3)}`);
    assert.equal(view.azimuthDeg, dir.azimuthDeg);
    assert.equal(view.pitchDeg, dir.pitchDeg);
  }
});

test('fitView keeps the subject inside the area that panels leave free', () => {
  const points = terrainBox(-30000, -5000, -12000, 9000);
  const inset = { left: 0, top: 60, right: 420, bottom: 0 };
  const wide = fitView(points, { viewport: VIEWPORT, padding: 0.05 });
  const narrow = fitView(points, { viewport: VIEWPORT, padding: 0.05, inset });
  assert.ok(narrow.distance > wide.distance * 1.05, 'less room means further away');
  const use = frameUse(points, narrow, { inset });
  assert.ok(use.useX <= 0.9 + 1e-3 && use.useY <= 0.9 + 1e-3);
});

test('fitView accepts {x, y, z} points, honours the distance limits and survives an empty list', () => {
  const tiny = [{ x: 10, y: 1000, z: 10 }, { x: 30, y: 1010, z: 0 }];
  assert.equal(fitView(tiny, { viewport: VIEWPORT, minDistance: 2500 }).distance, 2500);
  const huge = [[-1e6, 0, -1e6], [1e6, 0, 1e6]];
  assert.equal(fitView(huge, { viewport: VIEWPORT }).distance, VIEW_LIMITS.maxDistance);
  const none = fitView([], { viewport: VIEWPORT });
  assert.ok(Number.isFinite(none.distance));
  assert.ok(fitView([[NaN, 0, 0]], { viewport: VIEWPORT }).target.every(Number.isFinite));
});

test('routeAzimuth looks from the start of a route to its end', () => {
  const line = (dx, dz) => Array.from({ length: 30 }, (_, i) => ({ x: i * dx, y: 1000 + i * 10, z: i * dz }));
  close(routeAzimuth(line(0, -100)), 0, 1e-6, 'northbound');
  close(routeAzimuth(line(100, 0)), 90, 1e-6, 'eastbound');
  close(routeAzimuth(line(0, 100)), 180, 1e-6, 'southbound');
  close(routeAzimuth(line(-100, 0)), 270, 1e-6, 'westbound');
  // a round trip: towards the far side of the loop
  const loop = Array.from({ length: 60 }, (_, i) => ({ x: 2000 * Math.sin((i / 59) * 2 * Math.PI), y: 1000, z: -2000 + 2000 * Math.cos((i / 59) * 2 * Math.PI) }));
  close(Math.abs(turn(routeAzimuth(loop), 0)), 0, 12, 'the loop lies north of its start');
});

// ---------------------------------------------------------------- tracks

test('a flight starts and ends exactly at its views', () => {
  const a = { target: [0, 0, 4000], distance: 235000, azimuthDeg: 0, pitchDeg: 47, fov: 35 };
  const b = { target: [-42000, 2500, 14000], distance: 9000, azimuthDeg: 200, pitchDeg: 35, fov: 35 };
  const track = flightTrack(a, b, { heightAt: ridge });
  assert.deepEqual(track.at(0), a);
  assert.deepEqual(track.at(1), b);
  assert.ok(track.seconds >= 1.4 && track.seconds <= 4.2);
});

test('a long hop between two close views zooms out on the way, a short one does not', () => {
  const a = { target: [-70000, 1500, 0], distance: 8000, azimuthDeg: 0, pitchDeg: 40, fov: 35 };
  const far = { target: [90000, 1500, 0], distance: 8000, azimuthDeg: 0, pitchDeg: 40, fov: 35 };
  const near = { target: [-68000, 1500, 500], distance: 6000, azimuthDeg: 30, pitchDeg: 40, fov: 35 };
  const hop = flightTrack(a, far);
  assert.ok(hop.at(0.5).distance > 100000, `mid distance ${hop.at(0.5).distance}`);
  const step = flightTrack(a, near);
  for (let k = 0; k <= 1; k += 0.1) assert.ok(step.at(k).distance <= 8000 + 1e-6 && step.at(k).distance >= 6000 - 1e-6);
  assert.ok(hop.seconds > step.seconds, 'the long hop takes longer');
});

test('a flight never puts the camera into the ground', () => {
  // from the plain west of the ridge to the plain east of it, both low: the straight way cuts the ridge
  const a = { target: [-3500, 600, 0], distance: 1500, azimuthDeg: 90, pitchDeg: 8, fov: 35 };
  const b = { target: [3500, 600, 0], distance: 1500, azimuthDeg: 90, pitchDeg: 8, fov: 35 };
  const track = flightTrack(a, b, { heightAt: ridge });
  for (let i = 1; i < 100; i++) {
    const cam = viewPosition(track.at(i / 100));
    assert.ok(cam[1] >= ridge(cam[0]) + 100, `k=${i / 100}: camera ${cam[1].toFixed(0)} over ground ${ridge(cam[0]).toFixed(0)}`);
  }
});

test('keyframes are hit exactly and joined smoothly', () => {
  const keys = [
    { t: 0, view: { target: [0, 0, 0], distance: 1000, azimuthDeg: 180, pitchDeg: 10, fov: 35 } },
    { t: 0.4, view: { target: [1000, 0, 0], distance: 4000, azimuthDeg: 270, pitchDeg: 30, fov: 35 } },
    { t: 1, view: { target: [3000, 0, 500], distance: 16000, azimuthDeg: 360, pitchDeg: 50, fov: 35 } },
  ];
  const track = keyframeTrack(keys);
  close(track.at(0.4).distance, 4000, 1e-6);
  close(track.at(0.4).azimuthDeg, 270, 1e-9);
  assert.deepEqual(track.at(0.4).target.map(Math.round), [1000, 0, 0]);
  close(track.at(1).azimuthDeg, 360, 1e-9);
  // no jump anywhere, and the azimuth turns the long way that the keys describe
  let last = track.at(0);
  for (let i = 1; i <= 400; i++) {
    const v = track.at(i / 400);
    assert.ok(Math.abs(v.azimuthDeg - last.azimuthDeg) < 2, `azimuth step at ${i / 400}`);
    assert.ok(v.azimuthDeg >= last.azimuthDeg - 1e-9, 'azimuth keeps turning one way');
    assert.ok(Math.abs(Math.log(v.distance / last.distance)) < 0.03, `distance step at ${i / 400}`);
    last = v;
  }
});

test('the intro starts low over the foreland looking south and ends in the overview', () => {
  const plain = () => 650;
  const track = introTrack({ heightAt: plain, exaggeration: 1.5 });
  const start = track.at(0);
  close(start.azimuthDeg, 180, 1e-9, 'looking south');
  assert.ok(start.pitchDeg < 10, 'low');
  const cam = viewPosition(start);
  assert.ok(cam[2] < start.target[2], 'camera north of what it looks at');
  assert.ok(cam[1] > 650 * 1.5 + 200 && cam[1] < 8000, `camera height ${cam[1]}`);
  assert.deepEqual(track.at(1), { target: [...OVERVIEW.target], distance: OVERVIEW.distance, azimuthDeg: OVERVIEW.azimuthDeg, pitchDeg: OVERVIEW.pitchDeg, fov: OVERVIEW.fov });
  // continuous into the end view
  const before = track.at(0.999);
  close(before.distance, OVERVIEW.distance, OVERVIEW.distance * 0.01);
  close(turn(before.azimuthDeg, OVERVIEW.azimuthDeg), 0, 1);
  close(before.pitchDeg, OVERVIEW.pitchDeg, 0.5);
  for (let i = 0; i <= 100; i++) {
    const v = track.at(i / 100);
    assert.ok(v.pitchDeg >= VIEW_LIMITS.minPitchDeg && v.distance <= VIEW_LIMITS.maxDistance);
    assert.ok(viewPosition(v)[1] > 650 * 1.5 + 200);
  }
});

// ---------------------------------------------------------------- flight along a route

/** A slope rising to the north (-z) at 30 degrees from a valley floor at 900 m, with a side ridge. */
const slope = (x, z) => 900 + Math.max(0, -z) * 0.55 + 250 * Math.exp(-(((x - 900) / 300) ** 2));
/** A route up that slope with hairpins: 12 legs of 400 m to the east and west, 150 m further up each. */
function hairpins(exaggeration = 1) {
  const points = [];
  for (let leg = 0; leg < 12; leg++) {
    for (let i = 0; i < 20; i++) {
      const x = (leg % 2 === 0 ? i : 20 - i) * 20 - 200;
      const z = -(leg * 150 + i * 7.5);
      points.push({ x, y: slope(x, z) * exaggeration, z });
    }
  }
  return points;
}

test('the chase camera stays above the ground and sees the route', () => {
  for (const exaggeration of [1, 1.5]) {
    const route = hairpins(exaggeration);
    const track = followTrack(route, slope, { exaggeration, clearance: 200 });
    assert.ok(track.seconds >= 12 && track.seconds <= 36);
    close(track.length, 12 * 400, 400, 'length on the map');
    for (let i = 0; i <= 200; i++) {
      const view = track.at(i / 200);
      const cam = viewPosition(view);
      assert.ok(cam[1] >= slope(cam[0], cam[2]) * exaggeration + 200 - 1, `k=${i / 200}: camera ${cam[1].toFixed(0)}, ground ${(slope(cam[0], cam[2]) * exaggeration).toFixed(0)}`);
      assert.ok(view.pitchDeg >= VIEW_LIMITS.minPitchDeg && view.pitchDeg <= 80);
    }
  }
});

test('the chase camera follows the route from start to end without the hairpins', () => {
  const route = hairpins();
  const track = followTrack(route, slope);
  const first = track.at(0), last = track.at(1);
  assert.ok(Math.hypot(first.target[0] - route[0].x, first.target[2] - route[0].z) < 500, 'begins at the start');
  const end = route[route.length - 1];
  assert.ok(Math.hypot(last.target[0] - end.x, last.target[2] - end.z) < 400, 'ends at the summit');
  let lastZ = Infinity, maxTurn = 0, prev = first;
  for (let i = 0; i <= 300; i++) {
    const view = track.at(i / 300);
    assert.ok(view.target[2] <= lastZ + 5, `target keeps climbing north at k=${i / 300}`);
    lastZ = view.target[2];
    assert.ok(Math.abs(view.target[0]) < 260, 'target stays on the route corridor');
    maxTurn = Math.max(maxTurn, Math.abs(view.azimuthDeg - prev.azimuthDeg));
    prev = view;
  }
  // the route zigzags by 180 degrees twelve times; the camera heading barely moves
  assert.ok(maxTurn < 1.5, `largest heading step ${maxTurn.toFixed(2)} degrees`);
  close(Math.abs(turn(track.at(0.5).azimuthDeg, 0)), 0, 25, 'looking up the slope (north)');
});

test('followTrack lifts the camera over a ridge that would hide the route', () => {
  // the camera sits behind (south of) the target; a wall across the valley there blocks a low view
  const walled = (x, z) => slope(x, z) + (z > 1200 && z < 1500 ? 1400 : 0);
  const route = Array.from({ length: 60 }, (_, i) => ({ x: 0, y: walled(0, -i * 50), z: -i * 50 }));
  const open = followTrack(route, slope, { distance: 2400 });
  const blocked = followTrack(route, walled, { distance: 2400 });
  assert.ok(blocked.at(0.1).pitchDeg > open.at(0.1).pitchDeg + 5, `${blocked.at(0.1).pitchDeg} vs ${open.at(0.1).pitchDeg}`);
  for (let i = 0; i <= 50; i++) {
    const cam = viewPosition(blocked.at(i / 50));
    assert.ok(cam[1] >= walled(cam[0], cam[2]) + 200 - 1);
  }
});

test('followTrack copes with a route of one point', () => {
  const track = followTrack([{ x: 1, y: 2, z: 3 }], slope);
  assert.equal(track.seconds, 0);
  assert.deepEqual(track.at(0.5).target, [1, 2, 3]);
});

test('a flight whose end view lies inside a mountain ends above it instead', () => {
  const a = { target: [-3500, 600, 0], distance: 1500, azimuthDeg: 90, pitchDeg: 30, fov: 35 };
  const inside = { target: [1000, 1500, 0], distance: 900, azimuthDeg: 90, pitchDeg: 6, fov: 35 };
  assert.ok(viewPosition(inside)[1] < ridge(viewPosition(inside)[0]), 'the test view is below the surface');
  const track = flightTrack(a, inside, { heightAt: ridge });
  const end = viewPosition(track.at(1));
  assert.ok(end[1] >= ridge(end[0]) + 120 - 1, `ends at ${end[1].toFixed(0)}, ground ${ridge(end[0]).toFixed(0)}`);
  assert.deepEqual(track.at(1).target, inside.target);
  // no jump on the way in: neighbouring poses stay close together
  let last = viewPosition(track.at(0));
  for (let i = 1; i <= 400; i++) {
    const cam = viewPosition(track.at(i / 400));
    assert.ok(Math.hypot(cam[0] - last[0], cam[1] - last[1], cam[2] - last[2]) < 120, `step at k=${i / 400}`);
    last = cam;
  }
});
