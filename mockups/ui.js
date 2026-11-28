// Mockup of the interface over a still of the model, driven by real data through the real modules:
// baked tours and regions, bulletin, station and weather fixtures, tourConditions for the card.
// Actions work (selecting a tour updates the card); there is no 3D scene behind it.
//
//   ?bulletin=2026-04-08|2026-02-15|2026-04-13|2026-03-26|2026-04-25   moved by whole days so it is valid "now"
//   ?bulletin=none | expired | archive     (expired and archive use ?day=, default 2026-02-15)
//   ?tour=osm:r2667740   ?region=DE-BY-42   ?station=<id>   ?period=pm
//   ?sheet=open  ?tab=lawine|ebenen|touren|quellen          small screens
//   ?layers=gefahrenstellen,hangneigung    layers switched on in addition to the defaults
//   ?src=stale|error|loading|missing       state of the station source, to see the header chips
//   ?hover=1                               a fixed point under the pointer; moving the mouse fakes others
//   ?collapse=left|right|both
//   ?cardscroll=600  ?leftscroll=300      scroll a panel, for screenshots further down
//   ?bg=terrain-gefahr                     another still from mockups/_shots/ behind the interface
//   ?sources=open  ?toast=Text             the opened list of sources, a toast
//   ?focus=<data-fid>                      focus one control, to see the focus ring
//   ?selftest=1                            drive the interface and report focus/scroll/patch checks in #result
// "now" is the moment the station fixture was fetched (2026-11-28 20:53 in Berlin).

import { createUi } from '../src/app/ui/index.js';
import { buildViewModel, normalizeFilter } from '../src/app/viewmodel.js';
import { loadJson } from '../src/app/data.js';
import { normalizeBulletin } from '../src/domain/bulletin.js';
import { normalizeStations } from '../src/domain/stations.js';
import { fitSnow, snowSkill } from '../src/domain/snow.js';
import { tourConditions } from '../src/domain/conditions.js';
import { normalizeWeather, summarizeWeather } from '../src/domain/weather.js';

const BULLETINS = {
  '2026-02-15': () => import('../test/fixtures/bulletin-2026-02-15.json'),
  '2026-03-26': () => import('../test/fixtures/bulletin-2026-03-26.json'),
  '2026-04-08': () => import('../test/fixtures/bulletin-2026-04-08.json'),
  '2026-04-13': () => import('../test/fixtures/bulletin-2026-04-13.json'),
  '2026-04-25': () => import('../test/fixtures/bulletin-2026-04-25.json'),
};
const WEATHER_POINTS = [
  { id: 'rotwand', lat: 47.6501, lon: 11.9348 },
  { id: 'zugspitze', lat: 47.4211, lon: 10.9853 },
];
const DAY_MS = 86400e3;

const params = new URLSearchParams(location.search);
const errors = [];
addEventListener('error', (event) => errors.push(event.message));
addEventListener('unhandledrejection', (event) => errors.push(String(event.reason)));

/** For mockups/bench/chrome.sh (dump, debug): the result in the title and in #result. */
function report(text) {
  document.title = text;
  let el = document.getElementById('result');
  if (!el) {
    el = document.createElement('div');
    el.id = 'result';
    el.hidden = true;
    document.body.append(el);
  }
  el.textContent = text;
}

/** Moves a bulletin by whole days: `offset` 0 makes it valid at `now`, -1 lets it end before `now`. */
function moved(set, now, offset = 0) {
  const days = Math.ceil((now.getTime() - Date.parse(set.validTo)) / DAY_MS) + offset;
  const move = (iso) => new Date(Date.parse(iso) + days * DAY_MS).toISOString().replace('.000Z', 'Z');
  return {
    ...set,
    publicationTime: move(set.publicationTime),
    validFrom: move(set.validFrom),
    validTo: move(set.validTo),
    day: move(`${set.day}T12:00:00Z`).slice(0, 10),
  };
}

async function main() {
  const staticBase = new URL('../data/static/', location.href).href;
  const fixtureBase = new URL('../data/fixtures/2026-02-15/', location.href).href;
  const [regionsDoc, tours, meta, stationFeed, weatherFixture] = await Promise.all([
    loadJson(`${staticBase}regions.json`),
    loadJson(`${staticBase}tours.json`),
    loadJson(`${staticBase}terrain.meta.json`),
    import('../test/fixtures/stations-2026-11-28.json').then((m) => m.default),
    import('../test/fixtures/weather-2026-11-28.json').then((m) => m.default),
  ]);
  const regions = regionsDoc.regions;
  const now = new Date(stationFeed.fixture.fetchedAt);

  // Bulletin
  const wanted = params.get('bulletin') ?? '2026-04-08';
  const archive = wanted === 'archive';
  const day = wanted in BULLETINS ? wanted : params.get('day') in BULLETINS ? params.get('day') : '2026-02-15';
  let bulletin = null;
  if (wanted !== 'none') {
    const raw = normalizeBulletin((await BULLETINS[day]()).default, regions);
    bulletin = archive ? raw : moved(raw, now, wanted === 'expired' ? -1 : 0);
  }

  // Stations and snow
  const stations = normalizeStations(stationFeed, { regions, now });
  const snowModel = fitSnow(stations, { now, regions });
  const skill = snowSkill(snowModel, stations, { now });

  // Weather: two fixture points for the cards, the snapshot of the region centres for the region panel.
  const series = normalizeWeather(weatherFixture, WEATHER_POINTS);
  const summaries = Object.fromEntries(WEATHER_POINTS.map((p) => [p.id, summarizeWeather(series[p.id], now)]));
  const weatherFor = (tour) => {
    const at = tour.summit ?? tour.start;
    const dist = (p) => Math.hypot(p.lat - at.lat, (p.lon - at.lon) * Math.cos((at.lat * Math.PI) / 180));
    return summaries[[...WEATHER_POINTS].sort((a, b) => dist(a) - dist(b))[0].id];
  };
  let weatherByRegion = {};
  try {
    const [points, answer] = await Promise.all([loadJson(`${fixtureBase}points.json`), loadJson(`${fixtureBase}weather.json`)]);
    const list = Array.isArray(points) ? points : points.points;
    const byRegion = normalizeWeather(answer, list);
    weatherByRegion = Object.fromEntries(Object.entries(byRegion).map(([id, s]) => [id, summarizeWeather(s, now)]));
  } catch (error) {
    console.warn('no region weather snapshot', error);
  }

  const iso = now.toISOString();
  const stationSource = { loading: 'loading', stale: 'stale', error: 'error', missing: 'missing' }[params.get('src')] ?? 'ok';
  const state = {
    now,
    period: params.get('period') === 'pm' ? 'pm' : 'am',
    regionId: params.get('region'),
    tourId: params.get('tour'),
    stationId: params.get('station'),
    filter: normalizeFilter(null),
    hover: null,
    flying: false,
    layers: { schnee: false, gefahr: true, gefahrenstellen: false, hangneigung: false, regionen: true, touren: true, gipfel: true, stationen: true, orthofoto: false },
    sources: {
      bulletin: { state: bulletin ? 'ok' : 'missing', fetchedAt: iso, error: null, archive },
      stations: {
        state: stationSource,
        fetchedAt: stationSource === 'stale' ? new Date(now.getTime() - 26 * 3600e3).toISOString() : stationSource === 'ok' ? iso : null,
        error: stationSource === 'stale' || stationSource === 'error' ? 'HTTP 503 from static.avalanche.report' : null,
      },
      weather: { state: 'ok', fetchedAt: iso, error: null },
    },
  };
  for (const name of (params.get('layers') ?? '').split(',').filter(Boolean)) state.layers[name] = true;

  const data = {
    regions, tours, bulletin, stations, snowModel, snowSkill: skill, weatherByRegion, card: null,
    attribution: { terrain: meta.attribution, regions: regionsDoc.attribution },
  };

  function refreshCard() {
    const tour = tours.find((t) => t.id === state.tourId);
    data.card = tour ? tourConditions(tour, { bulletin, archive, snowModel, stations, weather: weatherFor(tour), now }) : null;
  }

  const fixedHover = () => {
    const region = regions.find((r) => r.id === 'DE-BY-42');
    return { ele_m: 1642, slopeDeg: 34, steepDeg: 38, aspectDeg: 40, regionIndex: region.index, inBavaria: true, x: region.center[0], z: region.center[1] };
  };
  if (params.get('hover')) state.hover = fixedHover();

  // Another still from mockups/_shots/ as the stand-in for the model (dev server only).
  const still = params.get('bg');
  if (still && /^[\w-]+$/.test(still)) document.getElementById('view').style.backgroundImage = `url(./_shots/${still}.png)`;

  const collapse = params.get('collapse');
  const ui = createUi(document.getElementById('ui'), {
    initial: {
      sheet: params.get('sheet') === 'open' ? 'open' : 'peek',
      tab: params.get('tab') ?? (state.tourId ? 'touren' : 'lawine'),
      collapsed: { left: collapse === 'left' || collapse === 'both', right: collapse === 'right' || collapse === 'both' },
    },
    onInsets: (insets) => {
      document.documentElement.dataset.insets = JSON.stringify(insets);
    },
    onAction(action) {
      switch (action.type) {
        case 'refresh':
          for (const source of Object.values(state.sources)) source.previous = source.state;
          for (const source of Object.values(state.sources)) source.state = 'loading';
          setTimeout(() => {
            for (const source of Object.values(state.sources)) source.state = source.previous;
            render();
            ui.toast('Mockup: Die Daten stammen aus aufgezeichneten Dateien.');
          }, 700);
          break;
        case 'layer': state.layers[action.name] = action.on; break;
        case 'period': state.period = action.period; break;
        case 'region': state.regionId = action.id; break;
        case 'tour':
          state.tourId = action.id;
          refreshCard();
          break;
        case 'tour-hover': document.documentElement.dataset.tourHover = action.id ?? ''; break;
        case 'station': state.stationId = action.id; break;
        case 'filter': state.filter = normalizeFilter(action.filter); break;
        case 'fly-tour':
          state.flying = true;
          setTimeout(() => {
            state.flying = false;
            render();
          }, 2500);
          break;
        case 'overview':
          state.tourId = null;
          state.stationId = null;
          refreshCard();
          break;
        default: console.warn('unknown action', action);
      }
      render();
    },
  });

  let renders = 0;
  function render() {
    ui.update(buildViewModel(state, data));
    renders++;
  }

  // Fake a point under the pointer from the mouse position, to exercise the readout on every move.
  const view = document.getElementById('view');
  view.addEventListener('pointermove', (event) => {
    const fx = event.clientX / innerWidth;
    const fy = event.clientY / innerHeight;
    const region = regions[Math.min(regions.length - 1, Math.floor(fx * regions.length))];
    const slope = Math.round((fx * 977) % 46);
    state.hover = {
      ele_m: Math.round(600 + (1 - fy) * 2200), slopeDeg: slope, steepDeg: slope + 4, aspectDeg: Math.round((fx + fy) * 720) % 360,
      regionIndex: fy > 0.3 && fy < 0.7 ? region.index : 0, inBavaria: fy < 0.7, x: region.center[0], z: region.center[1],
    };
    render();
  });
  view.addEventListener('pointerleave', () => {
    state.hover = params.get('hover') ? fixedHover() : null;
    render();
  });

  refreshCard();
  render();
  const scrollTo = (selector, value) => {
    const el = document.querySelector(selector);
    if (el && value) el.scrollTop = Number(value);
  };
  scrollTo('.card-body', params.get('cardscroll'));
  scrollTo('.panel-lawine .panel-body', params.get('leftscroll'));
  scrollTo('.sheet-body', params.get('sheetscroll'));
  if (params.get('sources') === 'open') document.querySelector('.foot-src').open = true;
  if (params.get('toast')) ui.toast(params.get('toast'), 0);
  if (params.get('focus')) [...document.querySelectorAll('[data-fid]')].find((el) => el.dataset.fid === params.get('focus'))?.focus();
  window.__mock = { state, data, ui, render, renders: () => renders };
  let line = `ready=1 errors=${errors.length} tours=${tours.length} stations=${stations.length} bulletin=${wanted} insets=${JSON.stringify(ui.insets())}`;
  if (params.get('selftest')) line += ` ${await selfTest({ state, render, fixedHover })}`;
  report(`${line} errors_after=${errors.length}`);
}

/**
 * ?selftest=1: drives the interface like a user and checks that updates patch instead of rebuild:
 * focus and scroll positions survive, hover updates touch nothing but the readout.
 * Returns "selftest pass=N fail=M [failed checks]".
 */
async function selfTest({ state, render, fixedHover }) {
  const failed = [];
  let passed = 0;
  const check = (name, ok) => (ok ? passed++ : failed.push(name));
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const $ = (selector) => document.querySelector(selector);
  const narrow = innerWidth < 900;
  const type = (input, value) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  // 1. typing in the search field keeps the focus and the caret's field
  if (narrow) $('[data-tab="touren"]').click();
  const search = $('.search input');
  search.focus();
  type(search, 'rot');
  check('search keeps focus', document.activeElement === search && search.value === 'rot');
  check('search filters', document.querySelectorAll('.tour-row').length === 2);
  type(search, 'rotw');
  check('search still focused', document.activeElement === search && search.value === 'rotw');
  type(search, '');
  check('search cleared', document.querySelectorAll('.tour-row').length === 64);

  // 2. hover updates change nothing outside the readout and keep the scroll position
  const scroller = narrow ? $('.sheet-body') : $('.tours-scroll');
  scroller.scrollTop = 300;
  const firstRegion = $('.region-row');
  const firstTour = $('.tour-row');
  await tick();
  let outside = 0;
  const where = new Set();
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const node = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (node?.closest('.readout')) continue;
      if (node?.id === 'ui' && record.attributeName === 'style') continue; // the inset variables for the camera
      outside++;
      where.add(`${record.type} ${record.attributeName ?? ''} on ${node?.tagName}.${node?.className}`);
    }
  });
  observer.observe($('#ui'), { subtree: true, childList: true, attributes: true, characterData: true });
  for (let i = 0; i < 60; i++) {
    state.hover = { ...fixedHover(), ele_m: 1000 + i * 7, slopeDeg: i % 45, steepDeg: (i % 45) + 3, aspectDeg: (i * 13) % 360 };
    render();
  }
  await tick();
  observer.disconnect();
  check(`hover leaves the rest alone (${outside} mutations outside the readout: ${[...where].join(', ')})`, outside === 0);
  check('hover keeps scroll', scroller.scrollTop === 300);
  check('hover keeps elements', $('.region-row') === firstRegion && $('.tour-row') === firstTour);
  check('readout shows the last hover', $('.readout').textContent.includes('1.413'));
  state.hover = null;
  render();
  check('readout hides', $('.readout').hidden === true);

  // 3. a layer switch keeps its focus and follows the state
  if (narrow) $('[data-tab="ebenen"]').click();
  const slope = [...document.querySelectorAll('.layer')].find((li) => li.dataset.layer === 'hangneigung').querySelector('input');
  slope.focus();
  slope.click();
  check('layer switch on', state.layers.hangneigung === true && slope.checked && document.activeElement === slope);
  check('legend appears', !!$('.legend-hangneigung'));
  slope.click();
  check('layer switch off', state.layers.hangneigung === false && !slope.checked && !$('.legend-hangneigung'));

  // 4. opening a region keeps the focus on its row
  if (narrow) $('[data-tab="lawine"]').click();
  const row = document.querySelectorAll('.region-row')[5];
  row.focus();
  row.click();
  check('region opens', state.regionId === 'DE-BY-42' && row.getAttribute('aria-expanded') === 'true' && document.activeElement === row);
  check('region detail shown', !row.nextElementSibling.hidden && row.nextElementSibling.childElementCount > 0);
  row.click();
  check('region closes', state.regionId === null && row.getAttribute('aria-expanded') === 'false' && row.nextElementSibling.hidden);

  // 5. the period switch is reachable when the bulletin has a split, disabled otherwise
  const [am, pm] = document.querySelectorAll('.seg input');
  if (state.sources.bulletin.state === 'ok' && !am.disabled) {
    pm.focus();
    pm.click();
    check('period switches', state.period === 'pm' && pm.checked && document.activeElement === pm);
    am.click();
  } else {
    check('period disabled with a note', am.disabled && pm.disabled && !$('.period .hint').hidden);
  }

  // 6. selecting a tour moves the focus to the card, closing it brings the focus back to the row
  if (narrow) $('[data-tab="touren"]').click();
  const tourRow = [...document.querySelectorAll('.tour-row')].find((el) => el.dataset.fid === 'tour-osm:r2667740');
  tourRow.focus();
  tourRow.click();
  check('card opens', state.tourId === 'osm:r2667740' && !$('.view-card').hidden && $('.view-list').hidden);
  check('focus moves to the card', document.activeElement === $('.card-name'));
  check('card has its sections', ['.card-profile svg', '.card-avalanche', '.card-snow', '.card-weather', '.links a'].every((sel) => !!$(sel)));
  check('links open in a new tab', [...document.querySelectorAll('.links a')].every((a) => a.target === '_blank' && a.rel.includes('noopener')));
  const cardBody = narrow ? $('.sheet-body') : $('.card-body');
  cardBody.scrollTop = 240;
  state.hover = fixedHover();
  render();
  check('card keeps scroll on update', cardBody.scrollTop === 240);
  $('.card [data-fid="card-close"]').focus();
  $('.card [data-fid="card-close"]').click();
  check('card closes', state.tourId === null && $('.view-card').hidden);
  check('focus returns to the tour row', document.activeElement === tourRow);

  // 7. the footer note is always there
  check('standing note visible', $('.foot-note').textContent.includes('ersetzt weder den amtlichen Lawinenlagebericht') && $('.foot-note').offsetParent !== null);
  state.hover = null;
  render();
  return `selftest pass=${passed} fail=${failed.length}${failed.length ? ` [${failed.join('; ')}]` : ''}`;
}

main().catch((error) => {
  errors.push(error.message);
  report(`ready=0 errors=${errors.length} first="${errors[0]}"`);
  console.error(error);
});
