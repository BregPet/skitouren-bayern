// Tiny on-screen HUD + frame-time meter shared by the mockups.

export function createHud() {
  const el = document.createElement('pre');
  el.className = 'hud';
  document.body.appendChild(el);
  return {
    set(lines) {
      el.textContent = Object.entries(lines)
        .map(([k, v]) => `${k.padEnd(14)} ${v}`)
        .join('\n');
    },
  };
}

// Rolling FPS over the last `windowMs`, plus a one-shot benchmark: after `warmupMs`, count
// frames for `measureMs` and resolve with { fps, frames, ms }.
export function createFpsMeter({ windowMs = 1000, warmupMs = 1500, measureMs = 4000 } = {}) {
  const stamps = [];
  const t0 = performance.now();
  let benchStart = -1;
  let benchFrames = 0;
  let resolveBench;
  const bench = new Promise((r) => (resolveBench = r));
  let done = false;
  return {
    bench,
    tick() {
      const now = performance.now();
      stamps.push(now);
      while (stamps.length && now - stamps[0] > windowMs) stamps.shift();
      if (!done && now - t0 >= warmupMs) {
        if (benchStart < 0) benchStart = now;
        else benchFrames++;
        if (now - benchStart >= measureMs) {
          done = true;
          const ms = now - benchStart;
          resolveBench({ fps: (benchFrames * 1000) / ms, frames: benchFrames, ms });
        }
      }
    },
    get fps() {
      const span = stamps[stamps.length - 1] - stamps[0];
      return stamps.length < 2 || span <= 0 ? 0 : ((stamps.length - 1) * 1000) / span;
    },
  };
}

export function params(defaults) {
  const q = new URLSearchParams(location.search);
  const out = { ...defaults };
  for (const [k, v] of Object.entries(defaults)) {
    if (!q.has(k)) continue;
    out[k] = typeof v === 'number' ? Number(q.get(k)) : q.get(k);
  }
  return out;
}

// Make a result readable from `chrome --dump-dom` (title + a #result element), and POST it to
// ?collect=<url> if given (mockups/bench/collect.mjs).
const collectUrl = new URLSearchParams(location.search).get('collect');
export function report(text) {
  document.title = text;
  if (collectUrl && !text.includes('PROGRESS')) {
    fetch(collectUrl, { method: 'POST', mode: 'no-cors', body: text }).catch(() => {});
  }
  let el = document.getElementById('result');
  if (!el) {
    el = document.createElement('div');
    el.id = 'result';
    el.hidden = true;
    document.body.appendChild(el);
  }
  el.textContent = text;
}
