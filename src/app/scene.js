// Renderer, camera, controls, sky and the world group. Renders on demand.
//
// Everything geographic goes into `world`, whose y-scale is the vertical exaggeration; data and
// geometry stay in true metres. Screen-facing helpers (labels, pins) must multiply elevations by
// `world.scale.y` when they need a world position.

import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { Sky } from 'three/addons/objects/Sky.js';

export const DEFAULT_EXAGGERATION = 1.5;

/** Overview: north up, looking down at about 45 degrees on the whole strip (about 250 km wide). */
export const OVERVIEW = Object.freeze({ target: [0, 0, 4000], distance: 235000, azimuthDeg: 0, pitchDeg: 47, fov: 35 });

/**
 * Camera position for a view. Azimuth 0 looks north (camera south of the target), 90 looks east
 * (camera in the west); pitch is the angle of the view direction below the horizon.
 */
export function viewPosition({ target, distance, azimuthDeg = 0, pitchDeg = 45 }) {
  const az = (azimuthDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  const flat = distance * Math.cos(pitch);
  return [target[0] - flat * Math.sin(az), target[1] + distance * Math.sin(pitch), target[2] + flat * Math.cos(az)];
}

/**
 * @param {HTMLElement} container
 * @param {{exaggeration?:number, pixelRatioCap?:number}} [opts]
 */
export function createScene(container, { exaggeration = DEFAULT_EXAGGERATION, pixelRatioCap = 1.5 } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, pixelRatioCap));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.5;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const world = new THREE.Group();
  world.name = 'world';
  world.scale.y = exaggeration;
  scene.add(world);

  const camera = new THREE.PerspectiveCamera(OVERVIEW.fov, 1, 100, 900000);
  const controls = new MapControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.zoomToCursor = true;
  controls.screenSpacePanning = false;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.minDistance = 800;
  controls.maxDistance = 420000;
  camera.position.fromArray(viewPosition(OVERVIEW));
  controls.target.fromArray(OVERVIEW.target);
  controls.update();

  // Sky dome follows the camera so it never clips; the sun direction is shared with the terrain shader.
  const sunDir = new THREE.Vector3();
  const sky = new Sky();
  sky.material.uniforms.turbidity.value = 2;
  sky.material.uniforms.rayleigh.value = 1.2;
  sky.material.uniforms.mieCoefficient.value = 0.003;
  sky.material.uniforms.mieDirectionalG.value = 0.8;
  scene.add(sky);

  // Lights for standard-material helpers (pins, markers); the terrain shades itself.
  const hemi = new THREE.HemisphereLight(0xdfe9ff, 0x54606e, 1.4);
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.2);
  scene.add(hemi, sun);

  const sunListeners = new Set();
  /** Sun from compass azimuth (degrees clockwise from north) and elevation above the horizon. */
  function setSun(azimuthDeg, elevationDeg) {
    const az = (azimuthDeg * Math.PI) / 180;
    const el = (elevationDeg * Math.PI) / 180;
    sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    sky.material.uniforms.sunPosition.value.copy(sunDir);
    sun.position.copy(sunDir).multiplyScalar(100000);
    for (const fn of sunListeners) fn(sunDir);
    invalidate();
  }

  let dirty = true;
  function invalidate() {
    dirty = true;
  }
  controls.addEventListener('change', invalidate);

  function resize() {
    const w = container.clientWidth || innerWidth;
    const h = container.clientHeight || innerHeight;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    invalidate();
  }
  addEventListener('resize', resize);
  resize();

  const frameListeners = new Set();
  const renderListeners = new Set();
  let last = performance.now();
  let frames = 0;
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    // Listeners return true while they animate (flights, fades); that keeps the loop drawing.
    for (const fn of frameListeners) if (fn(dt, now) === true) dirty = true;
    controls.update();
    if (dirty) {
      dirty = false;
      const distance = camera.position.distanceTo(controls.target);
      camera.near = Math.max(20, distance * 0.02);
      camera.far = distance * 3 + 500000;
      camera.updateProjectionMatrix();
      sky.position.copy(camera.position);
      sky.scale.setScalar(camera.far * 0.9);
      renderer.render(scene, camera);
      frames++;
      for (const fn of renderListeners) fn();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  setSun(140, 24); // late winter morning from the south-east

  return {
    renderer,
    scene,
    world,
    camera,
    controls,
    sunDir,
    setSun,
    /** fn(sunDir) whenever the sun moves; returns an unsubscribe function. */
    onSun(fn) {
      sunListeners.add(fn);
      fn(sunDir);
      return () => sunListeners.delete(fn);
    },
    /** Request a redraw. Call after changing anything visible. */
    invalidate,
    /** fn(dt, now) every animation frame; return true to keep rendering. Returns an unsubscribe function. */
    onFrame(fn) {
      frameListeners.add(fn);
      return () => frameListeners.delete(fn);
    },
    /** fn() after every rendered frame. Returns an unsubscribe function. */
    onRender(fn) {
      renderListeners.add(fn);
      return () => renderListeners.delete(fn);
    },
    get exaggeration() {
      return world.scale.y;
    },
    set exaggeration(value) {
      world.scale.y = value;
      invalidate();
    },
    get renderedFrames() {
      return frames;
    },
  };
}
