import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildViewModel, normalizeFilter, DEFAULT_FILTER, LAYER_ORDER, PROFILE_BOX } from '../src/app/viewmodel.js';
import { normalizeBulletin } from '../src/domain/bulletin.js';
import { normalizeStations } from '../src/domain/stations.js';
import { fitSnow, snowSkill } from '../src/domain/snow.js';
import { tourConditions } from '../src/domain/conditions.js';
import { normalizeWeather, summarizeWeather } from '../src/domain/weather.js';
import { DANGER_COLORS, SNOW_COLORS, SLOPE_COLORS } from '../src/domain/classify.js';

const root = resolve(import.meta.dirname, '..');
const json = (p) => JSON.parse(readFileSync(resolve(root, p), 'utf8'));
// A unit is glued to its number with a no-break space; the words around it keep normal spaces.
const nb = (text) => text.replace(/ (m|km|cm|Hm|%|°C|km\/h|Uhr|min|h|Tagen|Tag)(?!\p{L})/gu, '\u00a0$1').replace(/± /g, '±\u00a0');

const regionsDoc = json('public/data/static/regions.json');
const regions = regionsDoc.regions;
const tours = json('public/data/static/tours.json');
const feed = json('test/fixtures/stations-2026-11-28.json');
const NOW = new Date(feed.fixture.fetchedAt); // 2026-11-28 20:53 in Berlin
const stations = normalizeStations(feed, { regions, now: NOW });
const snowModel = fitSnow(stations, { now: NOW, regions });
const skill = snowSkill(snowModel, stations, { now: NOW });
const series = normalizeWeather(json('test/fixtures/weather-2026-11-28.json'), [{ id: 'rotwand' }, { id: 'zugspitze' }]);
const weather = summarizeWeather(series.rotwand, NOW);
const ROTWAND = 'osm:r2667740'; // Spitzingsee – Rotwand, region DE-BY-42
const REIBN = 'osm:r2810343'; // Große Reibn, a third of it outside the Bavarian regions

const bulletin = (day) => normalizeBulletin(json(`test/fixtures/bulletin-${day}.json`), regions);
const during = (set) => new Date(Date.parse(set.validTo) - 3600e3);

/** Moves a bulletin by whole days so that it is valid at `now` (what the mockup page does too). */
function shifted(set, now = NOW) {
  const day = 86400e3;
  const days = Math.ceil((now.getTime() - Date.parse(set.validTo)) / day);
  const move = (iso) => new Date(Date.parse(iso) + days * day).toISOString().replace('.000Z', 'Z');
  return { ...set, publicationTime: move(set.publicationTime), validFrom: move(set.validFrom), validTo: move(set.validTo), day: move(`${set.day}T12:00:00Z`).slice(0, 10) };
}

const okSources = (now = NOW) => ({
  bulletin: { state: 'ok', fetchedAt: now.toISOString(), error: null, archive: false },
  stations: { state: 'ok', fetchedAt: now.toISOString(), error: null },
  weather: { state: 'ok', fetchedAt: now.toISOString(), error: null },
});

function scene({ set = null, now = NOW, state = {}, data = {}, tourId = null, archive = false } = {}) {
  const sources = okSources(now);
  if (!set) sources.bulletin = { state: 'missing', fetchedAt: now.toISOString(), error: null, archive: false };
  sources.bulletin.archive = archive;
  const tour = tours.find((t) => t.id === tourId);
  return {
    state: {
      now, period: 'am', regionId: null, tourId, stationId: null, filter: null, hover: null, flying: false, sources,
      layers: { schnee: true, gefahr: true, gefahrenstellen: false, hangneigung: false, regionen: true, touren: true, gipfel: true, stationen: true },
      ...state,
    },
    data: {
      regions, tours, bulletin: set, stations, snowModel, snowSkill: skill, weatherByRegion: {},
      card: tour ? tourConditions(tour, { bulletin: set, archive, snowModel, stations, weather, now }) : null,
      attribution: { terrain: 'Geländemodell: Mapterhorn', regions: regionsDoc.attribution },
      ...data,
    },
  };
}
const vmOf = (opts) => {
  const { state, data } = scene(opts);
  return buildViewModel(state, data);
};

/** Every string anywhere in a view model. */
function stringsOf(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsOf(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) stringsOf(v, out);
  return out;
}
function assertClean(vm, label) {
  for (const text of stringsOf(vm)) {
    assert.ok(!/\b(null|NaN|undefined|Infinity)\b|\[object/.test(text), `${label}: "${text}"`);
  }
  JSON.stringify(vm, (key, value) => {
    assert.ok(typeof value !== 'number' || Number.isFinite(value), `${label}: non-finite number at "${key}"`);
    assert.ok(typeof value !== 'function', `${label}: function at "${key}"`);
    return value;
  });
}

// --- header ---------------------------------------------------------------------------------------

test('header: title, today, and one chip per source with its Stand', () => {
  const vm = vmOf({ set: shifted(bulletin('2026-02-15')) });
  assert.equal(vm.header.title, 'Skitouren Bayern');
  assert.equal(vm.header.dateText, 'Samstag, 28. November 2026');
  assert.equal(vm.header.refresh.label, 'Aktualisieren');
  assert.equal(vm.header.refresh.busy, false);
  assert.deepEqual(vm.header.sources.map((s) => [s.id, s.label, s.stateText, s.standText, s.tone]), [
    ['bulletin', 'Lagebericht', 'aktuell', nb('Stand 20:53 Uhr'), 'ok'],
    ['stations', 'Messstationen', 'aktuell', nb('Stand 20:53 Uhr'), 'ok'],
    ['weather', 'Wetter', 'aktuell', nb('Stand 20:53 Uhr'), 'ok'],
  ]);
});

test('header: loading, stale with its reason, error, missing', () => {
  const vm = vmOf({
    set: shifted(bulletin('2026-02-15')),
    state: {
      sources: {
        bulletin: { state: 'loading', fetchedAt: null, error: null, archive: false },
        stations: { state: 'stale', fetchedAt: '2026-11-27T10:05:00Z', error: 'HTTP 503 from static.avalanche.report', archive: false },
        weather: { state: 'error', fetchedAt: null, error: 'Failed to fetch' },
      },
    },
  });
  const [b, s, w] = vm.header.sources;
  assert.equal(vm.header.refresh.busy, true);
  assert.deepEqual([b.stateText, b.standText, b.tone], ['lädt', 'noch kein Stand', 'busy']);
  assert.deepEqual([s.stateText, s.tone], ['veraltet', 'warn']);
  assert.equal(s.standText, nb('Stand Fr., 27.11., 11:05 Uhr'));
  assert.equal(s.detail, 'Letzte Abfrage fehlgeschlagen: HTTP 503 from static.avalanche.report');
  assert.deepEqual([w.stateText, w.tone, w.detail], ['Fehler', 'error', 'Abfrage fehlgeschlagen: Failed to fetch']);

  const none = vmOf({}).header.sources[0];
  assert.deepEqual([none.stateText, none.tone], ['nicht vorhanden', 'off']);
  assert.match(none.detail, /keinen Bericht veröffentlicht/);
});

// --- Lawinenlage: status --------------------------------------------------------------------------

test('bulletin status: current says until when it is valid', () => {
  const set = bulletin('2026-04-08');
  const vm = vmOf({ set, now: new Date('2026-04-08T06:00:00Z') });
  assert.equal(vm.bulletin.status, 'current');
  assert.equal(vm.bulletin.statusText, nb('Gültig bis 17:00 Uhr'));
  assert.equal(vm.bulletin.publishedText, nb('Ausgegeben Di., 07.04., 17:00 Uhr'));
  assert.equal(vm.bulletin.tone, 'ok');
  assert.equal(vm.bulletin.note, null);
});

test('bulletin status: expired is shown as expired, never as current', () => {
  const set = bulletin('2026-04-08');
  const vm = vmOf({ set, now: new Date('2026-04-09T08:00:00Z') });
  assert.equal(vm.bulletin.status, 'expired');
  assert.equal(vm.bulletin.statusText, nb('Abgelaufen seit Mi., 08.04., 17:00 Uhr'));
  assert.equal(vm.bulletin.badge, 'abgelaufen');
  assert.equal(vm.bulletin.tone, 'warn');
  assert.match(vm.bulletin.note, /gilt nicht mehr/);
  assert.equal(vm.header.sources[0].stateText, 'abgelaufen', 'the source chip does not call an expired bulletin "aktuell"');
  assert.equal(vm.header.sources[0].tone, 'warn');
  assert.ok(!stringsOf(vm.bulletin).some((t) => /Gültig bis/.test(t)));
});

test('bulletin status: none explains why, archive is marked as not current', () => {
  const none = vmOf({});
  assert.equal(none.bulletin.status, 'none');
  assert.equal(none.bulletin.statusText, 'Kein Lagebericht vorhanden');
  assert.match(none.bulletin.note, /Saison hat noch nicht begonnen oder der Lawinenwarndienst hat keinen Bericht veröffentlicht/);
  assert.equal(none.bulletin.regions.length, 10);
  assert.ok(none.bulletin.regions.every((r) => !r.hasBulletin && r.text === '' && r.marks.length === 0), 'the status line says it once');

  const archive = vmOf({ set: bulletin('2026-02-15'), archive: true });
  assert.equal(archive.bulletin.status, 'archive');
  assert.equal(archive.bulletin.statusText, 'Archiv vom So., 15.02.2026');
  assert.match(archive.bulletin.note, /Nicht aktuell/);
  assert.equal(archive.bulletin.tone, 'warn');
  assert.equal(archive.header.sources[0].stateText, 'Archiv');
});

test('bulletin status: loading and error while there is no bulletin', () => {
  const loading = vmOf({ state: { sources: { ...okSources(), bulletin: { state: 'loading', fetchedAt: null, error: null } } } });
  assert.equal(loading.bulletin.status, 'loading');
  assert.equal(loading.bulletin.statusText, 'Lagebericht wird geladen');
  const failed = vmOf({ state: { sources: { ...okSources(), bulletin: { state: 'error', fetchedAt: null, error: 'HTTP 500' } } } });
  assert.equal(failed.bulletin.status, 'error');
  assert.equal(failed.bulletin.statusText, 'Lagebericht nicht erreichbar');
  assert.equal(failed.bulletin.note, 'Abfrage fehlgeschlagen: HTTP 500');
});

// --- Lawinenlage: regions -------------------------------------------------------------------------

test('regions: ten rows from west to east with the rating per elevation band', () => {
  const set = bulletin('2026-02-15'); // every bound is "treeline"
  const vm = vmOf({ set, now: during(set) });
  assert.deepEqual(vm.bulletin.regions.map((r) => r.id), [
    'DE-BY-11', 'DE-BY-12', 'DE-BY-20', 'DE-BY-30', 'DE-BY-41', 'DE-BY-42', 'DE-BY-43', 'DE-BY-51', 'DE-BY-52', 'DE-BY-60',
  ]);
  const by = Object.fromEntries(vm.bulletin.regions.map((r) => [r.id, r]));
  assert.equal(by['DE-BY-42'].name, 'Bayrische Voralpen Mitte');
  assert.equal(by['DE-BY-42'].text, '2 oberhalb der Waldgrenze, 1 darunter');
  assert.equal(by['DE-BY-12'].text, '3 oberhalb der Waldgrenze, 1 darunter');
  assert.equal(by['DE-BY-12'].max, 3);
  assert.deepEqual(by['DE-BY-12'].marks, [{ rating: 3, color: DANGER_COLORS[3] }, { rating: 1, color: DANGER_COLORS[1] }], 'highest band first');
  assert.ok(vm.bulletin.regions.every((r) => r.selected === false));
});

test('regions: numeric bounds and single bands', () => {
  const set = bulletin('2026-04-13');
  const vm = vmOf({ set, now: during(set) });
  const by = Object.fromEntries(vm.bulletin.regions.map((r) => [r.id, r]));
  assert.equal(by['DE-BY-30'].text, nb('1 unter 1.500 m, 2 darüber'));
  assert.equal(by['DE-BY-42'].text, '1 in allen Höhenlagen');
  assert.deepEqual(by['DE-BY-42'].marks, [{ rating: 1, color: DANGER_COLORS[1] }]);
});

test('regions: three bands and a band without a rating are spelled out', () => {
  const set = structuredClone(bulletin('2026-04-13'));
  const band = (lower_m, upper_m, rating, lowerTreeline = false, upperTreeline = false) => ({ lower_m, upper_m, rating, lowerTreeline, upperTreeline });
  set.regions['DE-BY-30'].bands.am = [band(-Infinity, 1500, 0), band(1500, 1700, 2, false, true), band(1700, Infinity, 3, true)];
  set.regions['DE-BY-41'].bands.am = [band(-Infinity, 1500, 0), band(1500, Infinity, 2)];
  const vm = vmOf({ set, now: during(set) });
  const by = Object.fromEntries(vm.bulletin.regions.map((r) => [r.id, r]));
  assert.equal(by['DE-BY-30'].text, nb('keine Angabe unter 1.500 m, 2 von 1.500 m bis zur Waldgrenze, 3 oberhalb der Waldgrenze'));
  assert.equal(by['DE-BY-41'].text, nb('keine Angabe unter 1.500 m, 2 darüber'));
  assert.deepEqual(by['DE-BY-41'].marks.map((m) => m.rating), [2, 0]);
  assert.equal(by['DE-BY-41'].marks[1].color, null);
});

test('period switch: a real split changes the rows, no split disables the switch with an explanation', () => {
  const split = bulletin('2026-04-08');
  const am = vmOf({ set: split, now: during(split) });
  const pm = vmOf({ set: split, now: during(split), state: { period: 'pm' } });
  assert.equal(am.bulletin.period.disabled, false);
  assert.equal(am.bulletin.period.note, null);
  assert.deepEqual(am.bulletin.period.options, [
    { value: 'am', label: 'Vormittag', selected: true },
    { value: 'pm', label: 'Nachmittag', selected: false },
  ]);
  const row = (vm, id) => vm.bulletin.regions.find((r) => r.id === id).text;
  assert.equal(row(am, 'DE-BY-42'), '1 in allen Höhenlagen');
  assert.equal(row(pm, 'DE-BY-42'), '2 in allen Höhenlagen');
  assert.equal(row(am, 'DE-BY-30'), nb('1 unter 1.800 m, 2 darüber'));
  assert.equal(row(pm, 'DE-BY-30'), nb('2 unter 1.800 m, 3 darüber'));

  const plain = bulletin('2026-02-15');
  const vm = vmOf({ set: plain, now: during(plain) });
  assert.equal(vm.bulletin.period.disabled, true);
  assert.equal(vm.bulletin.period.note, 'Der Bericht unterscheidet an diesem Tag nicht zwischen Vormittag und Nachmittag.');
  assert.equal(vmOf({}).bulletin.period.disabled, true);
  assert.equal(vmOf({}).bulletin.period.note, 'Ohne Lagebericht gibt es keine Tageszeiten.');
});

test('selected region: bands, treeline assumption, problems with aspects, the bulletin text', () => {
  const set = bulletin('2026-02-15');
  const vm = vmOf({ set, now: during(set), state: { regionId: 'DE-BY-42' } });
  assert.equal(vm.bulletin.regions.find((r) => r.id === 'DE-BY-42').selected, true);
  const d = vm.bulletin.detail;
  assert.equal(d.id, 'DE-BY-42');
  assert.equal(d.name, 'Bayrische Voralpen Mitte');
  assert.deepEqual(d.bands.map((b) => [b.rating, b.name, b.range, b.color]), [
    [2, 'mäßig', 'oberhalb der Waldgrenze', DANGER_COLORS[2]],
    [1, 'gering', 'unterhalb der Waldgrenze', DANGER_COLORS[1]],
  ]);
  assert.equal(d.treelineNote, nb('Die Waldgrenze ist für diese Region bei 1.700 m angenommen.'));
  assert.deepEqual(d.problems.map((p) => [p.name, p.aspectsText, p.range]), [
    ['Triebschnee', 'N, NO, O, SO, S, NW', 'oberhalb der Waldgrenze'],
    ['Altschnee', 'N, NO, O, NW', nb('über 2.000 m')],
  ]);
  assert.deepEqual(d.problems[1].aspects, [true, true, true, false, false, false, false, true]);
  assert.equal(d.lead, 'Eingewehte Bereiche sollten gemieden werden.');
  assert.deepEqual(d.texts.map((t) => t.title), ['Lawinengefahr', 'Schneedecke', 'Tendenz']);
  assert.match(d.texts[0].text, /^Die Lawinengefahr ist oberhalb der Waldgrenze mäßig/);
  assert.ok(d.texts[0].text.includes('\n'), 'paragraph breaks survive');
});

test('selected region: numeric bounds need no treeline note; problems follow the period', () => {
  const set = bulletin('2026-04-08');
  const am = vmOf({ set, now: during(set), state: { regionId: 'DE-BY-30' } }).bulletin.detail;
  assert.equal(am.treelineNote, null);
  assert.deepEqual(am.bands.map((b) => [b.rating, b.range]), [[2, nb('über 1.800 m')], [1, nb('unter 1.800 m')]]);
  assert.deepEqual(am.problems.map((p) => [p.name, p.when, p.range]), [
    ['Altschnee', 'ganztags', nb('über 1.800 m')],
    ['Gleitschnee', 'vormittags', nb('unter 2.000 m')],
  ]);
  assert.equal(am.problems[1].aspectsText, 'alle Expositionen');
  const pm = vmOf({ set, now: during(set), state: { regionId: 'DE-BY-30', period: 'pm' } }).bulletin.detail;
  assert.deepEqual(pm.problems.map((p) => [p.name, p.when]), [
    ['Altschnee', 'ganztags'], ['Nassschnee', 'nachmittags'], ['Nassschnee', 'nachmittags'],
  ]);
});

test('regions: a region that is missing from an otherwise complete bulletin says so', () => {
  const set = structuredClone(bulletin('2026-04-13'));
  delete set.regions['DE-BY-52'];
  const vm = vmOf({ set, now: during(set), state: { regionId: 'DE-BY-52' } });
  const row = vm.bulletin.regions.find((r) => r.id === 'DE-BY-52');
  assert.deepEqual([row.hasBulletin, row.text, row.marks], [false, 'kein Bericht für diese Region', []]);
  assert.equal(vm.bulletin.detail.noDataText, 'Für diese Region liegt kein Bericht vor.');
});

test('selected region without a bulletin, and an unknown problem type', () => {
  const none = vmOf({ state: { regionId: 'DE-BY-42' } }).bulletin.detail;
  assert.equal(none.hasBulletin, false);
  assert.equal(none.noDataText, 'Für diese Region liegt kein Bericht vor.');
  assert.deepEqual(none.bands, []);

  const set = structuredClone(bulletin('2026-04-13'));
  set.regions['DE-BY-42'].problems.push({ ...set.regions['DE-BY-42'].problems[0], type: 'ice_fall' }, { ...set.regions['DE-BY-42'].problems[0], type: 'favourable_situation' });
  const d = vmOf({ set, now: during(set), state: { regionId: 'DE-BY-42' } }).bulletin.detail;
  assert.deepEqual(d.problems.map((p) => [p.name, p.hazard]), [
    ['Nassschnee', true], ['Weiteres Lawinenproblem (ice fall)', true], ['günstige Situation', false],
  ]);
});

// --- Ebenen ---------------------------------------------------------------------------------------

test('layers: eight switches in a fixed order, with the legend of what is on', () => {
  const set = shifted(bulletin('2026-02-15'));
  const vm = vmOf({ set, state: { layers: { schnee: true, gefahr: true, gefahrenstellen: true, hangneigung: true, regionen: true, touren: true, gipfel: false, stationen: true } } });
  assert.deepEqual(vm.layers.items.map((l) => [l.name, l.label, l.on, l.disabled]), [
    ['schnee', 'Schneehöhe (Schätzung)', true, false],
    ['gefahr', 'Gefahrenstufe', true, false],
    ['gefahrenstellen', 'Gefahrenstellen', true, false],
    ['hangneigung', 'Hangneigung', true, false],
    ['regionen', 'Regionen', true, false],
    ['touren', 'Touren', true, false],
    ['gipfel', 'Gipfel', false, false],
    ['stationen', 'Messstationen', true, false],
  ]);
  assert.deepEqual(LAYER_ORDER.slice(0, 8), vm.layers.items.map((l) => l.name));
  const legend = Object.fromEntries(vm.layers.legends.map((l) => [l.id, l]));
  assert.deepEqual(Object.keys(legend), ['gefahr', 'gefahrenstellen', 'schnee', 'hangneigung']);
  assert.deepEqual(legend.gefahr.entries.map((e) => [e.label, e.color]), [
    ['1 gering', DANGER_COLORS[1]], ['2 mäßig', DANGER_COLORS[2]], ['3 erheblich', DANGER_COLORS[3]],
    ['4 groß', DANGER_COLORS[4]], ['5 sehr groß', DANGER_COLORS[5]],
  ]);
  assert.equal(legend.gefahr.title, 'Gefahrenstufe');
  assert.deepEqual(legend.schnee.entries.map((e) => e.color), [...SNOW_COLORS]);
  assert.deepEqual(legend.schnee.entries.map((e) => e.label), ['1', '20', '50', '100', '150', nb('200 cm')]);
  assert.equal(legend.schnee.note, nb('Grobe Schätzung aus Messstationen, typischer Fehler heute ± 8 cm.'));
  assert.deepEqual(legend.hangneigung.entries.map((e) => [e.label, e.color]), [
    ['30 bis 35°', SLOPE_COLORS[0]], ['35 bis 40°', SLOPE_COLORS[1]], ['ab 40°', SLOPE_COLORS[2]],
  ]);
  assert.equal(legend.gefahrenstellen.note, 'Gelände ab 30° in den Expositionen und Höhenlagen, die der Lagebericht nennt.');
});

test('layers: the danger legend names the period on a split day and flags an old bulletin', () => {
  const split = bulletin('2026-04-08');
  const pm = vmOf({ set: split, now: during(split), state: { period: 'pm' } });
  assert.equal(pm.layers.legends.find((l) => l.id === 'gefahr').title, 'Gefahrenstufe, Nachmittag');
  const old = vmOf({ set: split, now: new Date('2026-04-10T08:00:00Z') });
  assert.equal(old.layers.legends.find((l) => l.id === 'gefahr').note, 'Lagebericht abgelaufen');
  const archive = vmOf({ set: split, archive: true });
  assert.equal(archive.layers.legends.find((l) => l.id === 'gefahr').note, 'Archiv, nicht aktuell');
});

test('layers without data are off and disabled with the reason; the aerial photo only if the app offers it', () => {
  const vm = vmOf({ data: { stations: [], snowModel: null, snowSkill: null, tours: [] } });
  const by = Object.fromEntries(vm.layers.items.map((l) => [l.name, l]));
  assert.deepEqual([by.gefahr.on, by.gefahr.disabled, by.gefahr.reason], [false, true, 'kein Lagebericht vorhanden']);
  assert.deepEqual([by.gefahrenstellen.disabled, by.gefahrenstellen.reason], [true, 'kein Lagebericht vorhanden']);
  assert.deepEqual([by.schnee.on, by.schnee.disabled, by.schnee.reason], [false, true, 'zu wenige aktuelle Stationswerte']);
  assert.deepEqual([by.stationen.disabled, by.stationen.reason], [true, 'keine Stationsdaten']);
  assert.deepEqual([by.touren.disabled, by.touren.reason], [true, 'keine Touren geladen']);
  assert.deepEqual([by.hangneigung.disabled, by.regionen.disabled, by.gipfel.disabled], [false, false, false]);
  assert.deepEqual(vm.layers.legends.map((l) => l.id), [], 'no legend for layers that draw nothing');
  assert.equal(by.orthofoto, undefined);

  const withPhoto = vmOf({ state: { layers: { orthofoto: true, hangneigung: true } } });
  assert.deepEqual(withPhoto.layers.items.at(-1), { name: 'orthofoto', label: 'Luftbild', on: true, disabled: false, reason: null });
  assert.deepEqual(withPhoto.layers.legends.map((l) => l.id), ['hangneigung']);
});

test('layers: a snow model without an error figure says so', () => {
  const vm = vmOf({ data: { snowSkill: { strength: 0.25, relError: null, medianDepth_cm: null, mae_cm: null } } });
  assert.equal(vm.layers.legends.find((l) => l.id === 'schnee').note, 'Grobe Schätzung aus Messstationen. Der Fehler lässt sich heute nicht bestimmen.');
});

// --- Touren ---------------------------------------------------------------------------------------

test('tours: all 64 grouped by region from west to east, sorted by name inside a group', () => {
  const vm = vmOf({});
  assert.equal(vm.tours.countText, '64 Touren');
  assert.equal(vm.tours.emptyText, null);
  assert.deepEqual(vm.tours.groups.map((g) => [g.regionId, g.tours.length]), [
    ['DE-BY-11', 6], ['DE-BY-20', 17], ['DE-BY-30', 4], ['DE-BY-41', 2], ['DE-BY-42', 11], ['DE-BY-43', 8],
    ['DE-BY-51', 10], ['DE-BY-52', 2], ['DE-BY-60', 4],
  ]);
  const mitte = vm.tours.groups.find((g) => g.regionId === 'DE-BY-42');
  assert.equal(mitte.name, 'Bayrische Voralpen Mitte');
  assert.equal(mitte.countText, '11 Touren');
  const names = mitte.tours.map((t) => t.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'de')));
  const rotwand = mitte.tours.find((t) => t.id === ROTWAND);
  assert.deepEqual(rotwand, {
    id: ROTWAND, name: 'Spitzingsee – Rotwand', selected: false,
    ascent: nb('791 Hm'), length: nb('6,6 km'), top: nb('1.884 m'), topName: 'Rotwand',
    kind: 'gipfel', kindLabel: 'Gipfeltour', difficulty: null, difficultyLabel: 'ohne Angabe',
    label: nb('Spitzingsee – Rotwand: Gipfeltour, 791 Hm, 6,6 km, Rotwand 1.884 m, Schwierigkeit ohne Angabe'),
  });
  assert.deepEqual(vm.tours.filter, { ...DEFAULT_FILTER });
  assert.equal(vm.tours.activeFilters, 0);
});

test('tours: the group header carries the region ratings of the selected period', () => {
  const set = bulletin('2026-02-15');
  const vm = vmOf({ set, now: during(set) });
  assert.deepEqual(vm.tours.groups.find((g) => g.regionId === 'DE-BY-42').marks.map((m) => m.rating), [2, 1]);
  assert.deepEqual(vmOf({}).tours.groups[0].marks, []);
});

test('tours: search ignores case and accents and also finds summit names', () => {
  const find = (q) => vmOf({ state: { filter: { q } } }).tours;
  const rot = find('rotwand');
  assert.deepEqual(rot.groups.flatMap((g) => g.tours.map((t) => t.name)), ["Rotwand Reib'n", 'Spitzingsee – Rotwand']);
  assert.equal(rot.countText, '2 von 64 Touren');
  assert.deepEqual(find('ROSSKOPF').groups.flatMap((g) => g.tours.map((t) => t.name)), ['Rosskopf – Tourenanstieg']);
  assert.deepEqual(find('funtenseetauern').groups.flatMap((g) => g.tours.map((t) => t.name)), ['Große Reibn'], 'by summit name');
  assert.deepEqual(find('grosse reibn').groups.flatMap((g) => g.tours.map((t) => t.name)), ['Große Reibn'], 'ß matches ss');
  const nothing = find('matterhorn');
  assert.deepEqual(nothing.groups, []);
  assert.equal(nothing.countText, '0 von 64 Touren');
  assert.equal(nothing.emptyText, 'Keine Tour passt zu diesen Filtern.');
});

test('tours: filters for region, kind, difficulty and ascent combine', () => {
  const list = (filter) => vmOf({ state: { filter } }).tours;
  assert.deepEqual(list({ region: 'DE-BY-52' }).groups.map((g) => [g.regionId, g.tours.length]), [['DE-BY-52', 2]]);
  assert.equal(list({ kind: 'piste' }).countText, '9 von 64 Touren');
  assert.equal(list({ kind: 'rundtour' }).countText, '2 von 64 Touren');
  assert.equal(list({ difficulty: 'schwer' }).countText, '1 von 64 Touren');
  assert.equal(list({ difficulty: 'none' }).countText, '29 von 64 Touren');
  const big = list({ ascentMin: 1200 });
  assert.ok(big.groups.flatMap((g) => g.tours).every((t) => Number(t.ascent.replace(/\D/g, '')) >= 1200));
  const expected = tours.filter((t) => t.ascent_m >= 600 && t.ascent_m <= 800 && t.kind === 'gipfel' && t.regionId === 'DE-BY-20').length;
  const combined = list({ ascentMin: 600, ascentMax: 800, kind: 'gipfel', region: 'DE-BY-20' });
  assert.equal(combined.groups[0].tours.length, expected);
  assert.equal(combined.activeFilters, 3, 'the ascent range counts once');
  assert.deepEqual(combined.filter, { q: '', region: 'DE-BY-20', kind: 'gipfel', difficulty: '', ascentMin: 600, ascentMax: 800 });
});

test('tours: filter options come from the data', () => {
  const o = vmOf({}).tours.options;
  assert.deepEqual(o.regions[0], { value: '', label: 'alle Regionen' });
  assert.deepEqual(o.regions.slice(1).map((r) => r.value), ['DE-BY-11', 'DE-BY-20', 'DE-BY-30', 'DE-BY-41', 'DE-BY-42', 'DE-BY-43', 'DE-BY-51', 'DE-BY-52', 'DE-BY-60']);
  assert.deepEqual(o.kinds, [
    { value: '', label: 'alle Arten' }, { value: 'gipfel', label: 'Gipfeltour' }, { value: 'rundtour', label: 'Rundtour' }, { value: 'piste', label: 'Pistentour' },
  ]);
  assert.deepEqual(o.difficulties.map((d) => [d.value, d.label]), [['', 'alle'], ['leicht', 'leicht'], ['mittel', 'mittel'], ['schwer', 'schwer'], ['none', 'ohne Angabe']]);
  assert.deepEqual(o.ascent, { min: 300, max: 4750, step: 50 });
});

test('normalizeFilter fills defaults and drops nonsense', () => {
  assert.deepEqual(normalizeFilter(null), { ...DEFAULT_FILTER });
  assert.deepEqual(normalizeFilter({ q: '  Rot ', ascentMin: '600', ascentMax: '', kind: 'piste', region: 7 }), {
    q: '  Rot ', region: '', kind: 'piste', difficulty: '', ascentMin: 600, ascentMax: null,
  });
  assert.deepEqual(normalizeFilter({ ascentMin: -5, ascentMax: 'abc' }), { ...DEFAULT_FILTER });
});

test('tours: the selected tour is flagged in the list', () => {
  const vm = vmOf({ tourId: ROTWAND });
  const flags = vm.tours.groups.flatMap((g) => g.tours).filter((t) => t.selected).map((t) => t.id);
  assert.deepEqual(flags, [ROTWAND]);
});

// --- Tourenkarte ----------------------------------------------------------------------------------

test('card: no tour, no card; an unknown tour id gives no card either', () => {
  assert.equal(vmOf({}).card, null);
  assert.equal(vmOf({ state: { tourId: 'osm:r0' } }).card, null);
});

test('card: key figures of the tour', () => {
  const card = vmOf({ tourId: ROTWAND }).card;
  assert.equal(card.id, ROTWAND);
  assert.equal(card.name, 'Spitzingsee – Rotwand');
  assert.equal(card.regionText, 'Bayrische Voralpen Mitte');
  assert.deepEqual(card.facts.map((f) => [f.label, f.value]), [
    ['Höhenmeter', nb('791 Hm')],
    ['Länge', nb('6,6 km')],
    ['Start', nb('1.083 m')],
    ['Gipfel', nb('Rotwand, 1.884 m')],
    ['Art', 'Gipfeltour'],
    ['Schwierigkeit', 'ohne Angabe'],
  ]);
  assert.deepEqual([card.fly.label, card.fly.busy], ['Route abfliegen', false]);
  const flying = vmOf({ tourId: ROTWAND, state: { flying: true } }).card.fly;
  assert.deepEqual([flying.label, flying.busy], ['Flug läuft', true]);

  const reibn = vmOf({ tourId: REIBN }).card;
  assert.deepEqual(reibn.facts.find((f) => f.id === 'descent'), { id: 'descent', label: 'Abstieg', value: nb('3.601 Hm') });
  assert.equal(reibn.facts.find((f) => f.id === 'kind').value, 'Rundtour');
  const noName = tours.find((t) => !t.summit.name);
  const top = vmOf({ tourId: noName.id }).card.facts.find((f) => f.id === 'summit');
  assert.deepEqual([top.label, top.value], ['Höchster Punkt', nb(`${new Intl.NumberFormat('de-DE').format(noName.summit.ele_m)} m`)]);
});

test('card: links open the tour page if there is one, otherwise the Bergfex list', () => {
  const links = vmOf({ tourId: ROTWAND }).card.links;
  assert.deepEqual(links.map((l) => [l.id, l.label, l.href]), [
    ['bergfex', 'Skitouren in Bayern auf Bergfex', 'https://www.bergfex.de/sommer/bayern/touren/skitour/'],
    ['bulletin', 'Amtlicher Lawinenlagebericht', 'https://lawinenwarndienst.bayern.de/'],
    ['dav', 'DAV Bergwetter', 'https://www.alpenverein.de/bergwetter'],
    ['osm', 'Route auf OpenStreetMap', 'https://www.openstreetmap.org/relation/2667740'],
  ]);
  const own = tours.map((t) => (t.id === ROTWAND ? { ...t, bergfex_url: 'https://www.bergfex.de/sommer/bayern/touren/skitour/123,rotwand/' } : t));
  const withUrl = vmOf({ tourId: ROTWAND, data: { tours: own } }).card.links[0];
  assert.deepEqual([withUrl.label, withUrl.href], ['Tour auf Bergfex', 'https://www.bergfex.de/sommer/bayern/touren/skitour/123,rotwand/']);
  const unsafe = tours.map((t) => (t.id === ROTWAND ? { ...t, bergfex_url: 'javascript:alert(1)', osm_url: 'ftp://x' } : t));
  const safe = vmOf({ tourId: ROTWAND, data: { tours: unsafe } }).card.links;
  assert.equal(safe[0].href, 'https://www.bergfex.de/sommer/bayern/touren/skitour/', 'only http(s) links are passed on');
  assert.equal(safe.find((l) => l.id === 'osm'), undefined);
});

test('card profile: geometry stays inside the box, the summit is marked, steep terrain is flagged', () => {
  const set = shifted(bulletin('2026-02-15'));
  const p = vmOf({ set, tourId: ROTWAND }).card.profile;
  const { width, height, plot } = PROFILE_BOX;
  assert.deepEqual([p.width, p.height], [width, height]);
  const numbers = p.line.match(/-?\d+(\.\d+)?/g).map(Number);
  assert.ok(numbers.length >= 200, 'a real line');
  for (let i = 0; i < numbers.length; i += 2) {
    assert.ok(numbers[i] >= plot.x0 - 0.01 && numbers[i] <= plot.x1 + 0.01, `x ${numbers[i]}`);
    assert.ok(numbers[i + 1] >= plot.y0 - 0.01 && numbers[i + 1] <= plot.y1 + 0.01, `y ${numbers[i + 1]}`);
  }
  assert.match(p.line, /^M/);
  assert.match(p.area, /Z$/);
  assert.ok(Math.abs(p.summit.x - plot.x1) < 2, 'the Rotwand summit is the end of the line');
  assert.equal(p.summit.label, nb('Rotwand 1.884 m'));
  assert.equal(p.label, nb('Höhenprofil Spitzingsee – Rotwand, von 1.083 m auf 1.884 m'));
  // danger bands of DE-BY-42 on 15 Feb: 1 below the assumed treeline at 1,700 m, 2 above
  assert.deepEqual(p.bands.map((b) => b.rating), [1, 2]);
  assert.deepEqual(p.bands.map((b) => b.color), [DANGER_COLORS[1], DANGER_COLORS[2]]);
  const [low, high] = p.bands;
  assert.ok(Math.abs(low.y - (high.y + high.h)) < 0.01, 'the bands meet at the treeline');
  assert.ok(Math.abs(low.x - plot.x0) < 0.01 && Math.abs(low.w - (plot.x1 - plot.x0)) < 0.01, 'one region: full width');
  assert.deepEqual(p.lines.map((l) => l.label), [nb('Waldgrenze 1.700 m')]);
  assert.ok(Math.abs(p.lines[0].y - low.y) < 0.01);
  assert.equal(p.bandsText, 'Hintergrund: Gefahrenstufen');
  // 89 % of the route has terrain of 30 degrees or more within 100 m
  const steepWidth = p.steep.reduce((sum, s) => sum + s.w, 0);
  assert.ok(steepWidth / (plot.x1 - plot.x0) > 0.8 && steepWidth / (plot.x1 - plot.x0) < 0.95, `steep share ${steepWidth}`);
  assert.ok(p.steep.every((s) => SLOPE_COLORS.includes(s.color) && s.w > 0));
  assert.deepEqual(p.steepLegend.map((s) => s.label), ['30 bis 35°', '35 bis 40°', 'ab 40°']);
  assert.ok(p.yTicks.length >= 2 && p.yTicks.every((t) => t.y >= plot.y0 - 0.01 && t.y <= plot.y1 + 0.01));
  assert.equal(p.xTicks.at(-1).label, nb('6,6 km'));
  assert.equal(p.xTicks[0].label, '0');
});

test('card profile: the period picks the bands; without a bulletin there are none', () => {
  const split = shifted(bulletin('2026-04-08'));
  const am = vmOf({ set: split, tourId: ROTWAND }).card.profile;
  const pm = vmOf({ set: split, tourId: ROTWAND, state: { period: 'pm' } }).card.profile;
  assert.deepEqual([am.bands.map((b) => b.rating), pm.bands.map((b) => b.rating)], [[1], [2]]);
  assert.equal(am.bandsText, 'Hintergrund: Gefahrenstufen Vormittag');
  assert.equal(pm.bandsText, 'Hintergrund: Gefahrenstufen Nachmittag');
  assert.deepEqual(am.lines, []);
  const none = vmOf({ tourId: ROTWAND }).card.profile;
  assert.deepEqual(none.bands, []);
  assert.equal(none.bandsText, 'Ohne Gefahrenstufen: kein Lagebericht vorhanden.');
});

test('card profile: a route that leaves the Bavarian regions has gaps in the background', () => {
  const set = shifted(bulletin('2026-02-15'));
  const p = vmOf({ set, tourId: REIBN }).card.profile;
  const { plot } = PROFILE_BOX;
  const covered = p.bands.filter((b) => b.rating === 1).reduce((sum, b) => sum + b.w, 0);
  assert.ok(covered / (plot.x1 - plot.x0) > 0.55 && covered / (plot.x1 - plot.x0) < 0.75, `covered ${covered}`);
  assert.ok(p.line.length < 9000, 'a long route is thinned out');
  assert.ok(p.summit.x > plot.x0 + 20 && p.summit.x < plot.x1 - 20, 'the highest point lies inside a round trip');
});

test('card terrain: steep shares and the aspects of the route', () => {
  const t = vmOf({ tourId: ROTWAND }).card.terrain;
  assert.equal(t.corridorTitle, 'Anteil der Route mit steilem Gelände im Umkreis von 100 m');
  assert.deepEqual(t.rows.map((r) => [r.label, r.value, r.share]), [
    ['ab 30°', nb('89 %'), 0.888],
    ['ab 35°', nb('71 %'), 0.712],
    ['ab 40°', nb('46 %'), 0.461],
  ]);
  assert.deepEqual(t.maxOwn, { label: 'Steilste Stelle der Spur', value: '37°' });
  assert.equal(t.rose.shares.length, 8);
  assert.equal(Math.max(...t.rose.shares), 1, 'normalised to the largest sector');
  assert.equal(t.rose.text, nb('SW 42 %, S 27 %, W 19 %'));
});

test('card avalanche: one block when both periods agree, with band shares and problem shares', () => {
  const set = shifted(bulletin('2026-02-15'));
  const a = vmOf({ set, tourId: ROTWAND }).card.avalanche;
  assert.equal(a.status, 'current');
  assert.equal(a.statusText, nb('Lagebericht gültig bis So., 29.11., 17:00 Uhr'));
  assert.equal(a.periods.length, 1);
  assert.equal(a.periods[0].title, null);
  const region = a.periods[0].regions[0];
  assert.equal(region.name, 'Bayrische Voralpen Mitte');
  assert.equal(region.shareText, 'ganze Route');
  assert.deepEqual(region.bands.map((b) => [b.level, b.range, b.shareText, b.color]), [
    ['Stufe 2 (mäßig)', 'oberhalb der Waldgrenze', nb('15 % der Route'), DANGER_COLORS[2]],
    ['Stufe 1 (gering)', 'unterhalb der Waldgrenze', nb('85 % der Route'), DANGER_COLORS[1]],
  ]);
  assert.equal(region.maxText, null, 'the route reaches the highest band of the region');
  const [wind, old] = region.problems;
  assert.deepEqual([wind.name, wind.aspectsText, wind.range], ['Triebschnee', 'N, NO, O, SO, S, NW', 'oberhalb der Waldgrenze']);
  assert.deepEqual(wind.shares.map((s) => [s.label, s.value]), [
    ['in der Höhenlage des Problems', nb('15 %')],
    ['zusätzlich in seinen Expositionen', nb('8 %')],
    ['zusätzlich mit Gelände ab 30° im Umkreis von 100 m', nb('8 %')],
  ]);
  assert.equal(wind.steepestText, 'Steilstes Gelände dort: 73°');
  assert.deepEqual(wind.rose.problem, [true, true, true, true, true, false, false, true]);
  assert.equal(wind.rose.route.length, 8);
  assert.equal(old.name, 'Altschnee');
  assert.equal(old.shares, null);
  assert.equal(old.notReachedText, 'Die Route erreicht die Höhenlage dieses Problems nicht.');
  assert.equal(a.treelineText, nb('Die Waldgrenze ist bei 1.700 m angenommen.'));
  assert.equal(a.outsideText, null);
});

test('card avalanche: morning and afternoon side by side when they differ', () => {
  const set = shifted(bulletin('2026-04-08'));
  const a = vmOf({ set, tourId: ROTWAND }).card.avalanche;
  assert.deepEqual(a.periods.map((p) => [p.id, p.title]), [['am', 'Vormittag'], ['pm', 'Nachmittag']]);
  assert.deepEqual(a.periods.map((p) => p.regions[0].bands.map((b) => [b.level, b.range, b.shareText])), [
    [['Stufe 1 (gering)', 'alle Höhenlagen', nb('100 % der Route')]],
    [['Stufe 2 (mäßig)', 'alle Höhenlagen', nb('100 % der Route')]],
  ]);
  assert.deepEqual(a.periods.map((p) => p.regions[0].problems.map((x) => x.name)), [['Gleitschnee'], ['Nassschnee']]);
  assert.equal(a.treelineText, null);
});

test('card avalanche: expired, archive and none are named; none has no periods', () => {
  const set = bulletin('2026-04-08');
  const expired = vmOf({ set, tourId: ROTWAND }).card.avalanche; // NOW is in November
  assert.equal(expired.status, 'expired');
  assert.equal(expired.statusText, nb('Lagebericht abgelaufen seit Mi., 08.04., 17:00 Uhr'));
  assert.equal(expired.periods.length, 2, 'the facts of the old bulletin stay visible');
  const archive = vmOf({ set, tourId: ROTWAND, archive: true }).card.avalanche;
  assert.equal(archive.statusText, 'Lagebericht aus dem Archiv vom Mi., 08.04.2026, nicht aktuell');
  const none = vmOf({ tourId: ROTWAND }).card.avalanche;
  assert.equal(none.status, 'none');
  assert.equal(none.statusText, 'Kein Lagebericht vorhanden');
  assert.deepEqual(none.periods, []);
  assert.match(none.note, /keine Angaben zu Gefahrenstufen/);
});

test('card avalanche: a route partly outside the regions says so, and the region max is named when the route stays below it', () => {
  const set = shifted(bulletin('2026-02-15'));
  const reibn = vmOf({ set, tourId: REIBN }).card.avalanche;
  assert.equal(reibn.periods[0].regions[0].shareText, nb('66 % der Route'));
  assert.match(reibn.outsideText, /^34\u00a0% der Route liegen außerhalb der bayerischen Warnregionen/);
  const low = tours.find((t) => t.regionId === 'DE-BY-42' && t.maxEle_m < 1650);
  const region = vmOf({ set, tourId: low.id }).card.avalanche.periods[0].regions[0];
  assert.deepEqual(region.bands.map((b) => b.level), ['Stufe 1 (gering)']);
  assert.equal(region.maxText, 'Höchste Stufe der Region, auch abseits der Route: 2');
});

test('card snow: estimate with its error next to the nearest stations', () => {
  const s = vmOf({ tourId: ROTWAND }).card.snow;
  assert.deepEqual(s.points.map((p) => [p.label, p.ele, p.value, p.note]), [
    ['am Start', nb('1.083 m'), nb('etwa 12 cm'), null],
    ['am höchsten Punkt', nb('1.874 m'), nb('etwa 28 cm'), null],
  ]);
  assert.equal(s.errorText, nb('Typischer Fehler heute ± 8 cm, geschätzt aus 117 Stationen.'));
  assert.equal(s.noModelText, null);
  assert.deepEqual(s.stations.map((x) => [x.name, x.hs, x.d24, x.ele, x.dist, x.age]), [
    ['Spitzingsee Feuerwehrhaus', nb('14 cm'), nb('−1 cm'), nb('1.100 m'), nb('0,3 km'), nb('vor 33 min')],
    ['Wendelstein', nb('25 cm'), nb('−1 cm'), nb('1.580 m'), nb('9,0 km'), nb('vor 33 min')],
    ['Ackernalm', nb('1 cm'), nb('−2 cm'), nb('1.324 m'), nb('7,4 km'), nb('vor 53 min')],
  ]);
  assert.equal(s.stations[0].id, '7a1258b0-e20f-44d5-9c3d-3cfbca8ecf09');
});

test('card snow: extrapolated points are marked; without a model there is no estimate', () => {
  const { state, data } = scene({ tourId: ROTWAND });
  data.card = structuredClone(data.card);
  data.card.snow.summit.extrapolated = true;
  const s = buildViewModel(state, data).card.snow;
  assert.equal(s.points[1].note, 'hochgerechnet, außerhalb des Höhenbereichs der Stationen');

  const bare = vmOf({ tourId: ROTWAND, data: { stations: [], snowModel: null, snowSkill: null } });
  const tour = tours.find((t) => t.id === ROTWAND);
  const { state: st, data: d } = scene({ tourId: ROTWAND });
  d.card = tourConditions(tour, { now: NOW });
  const none = buildViewModel(st, d).card.snow;
  assert.deepEqual(none.points, []);
  assert.equal(none.noModelText, 'Keine Schätzung: zu wenige aktuelle Stationswerte.');
  assert.equal(none.noStationsText, 'Keine Station mit aktuellem Messwert im Umkreis von 25 km.');
  assert.ok(bare.card.snow);
});

test('card weather: now, the next 24 and 48 hours and three days, with the model named', () => {
  const w = vmOf({ tourId: ROTWAND }).card.weather;
  assert.match(w.sourceText, /ICON-D2 über Open-Meteo/);
  assert.match(w.sourceText, /ICON-EU/);
  assert.match(w.snowText, /0,7 cm je mm Niederschlag/);
  assert.equal(w.now.title, nb('Jetzt, 21:00 Uhr'));
  assert.deepEqual(w.now.facts.map((f) => [f.label, f.value]), [
    ['Temperatur', nb('−10 °C')],
    ['Nullgradgrenze', nb('2.080 m')],
    ['Wind auf etwa 3.000 m (700 hPa)', nb('22 km/h aus O')],
    ['Wind auf etwa 1.500 m (850 hPa)', nb('17 km/h aus SO')],
    ['Böen', nb('20 km/h')],
    ['Bewölkung', nb('0 %')],
    ['Sicht', nb('24 km')],
  ]);
  assert.deepEqual(w.windows.cols, ['nächste 24 h', 'nächste 48 h']);
  assert.deepEqual(w.windows.rows.map((r) => [r.label, ...r.cells]), [
    ['Neuschnee laut Modell', nb('0 cm'), nb('1,9 cm')],
    ['Nullgradgrenze', nb('2.080 bis 2.720 m'), nb('1.150 bis 2.720 m')],
    ['Schneefallgrenze', '–', nb('1.220 bis 1.290 m')],
    ['Wind auf etwa 3.000 m (700 hPa)', nb('bis 24 km/h aus O'), nb('bis 24 km/h aus NW')],
    ['Böen', nb('bis 21 km/h'), nb('bis 27 km/h')],
    ['Bewölkung', nb('im Mittel 53 %'), nb('im Mittel 76 %')],
    ['Sicht', nb('ab 22 km'), nb('ab 240 m')],
  ]);
  assert.deepEqual(w.days.cols.map((c) => [c.title, c.tag]), [['Sa., 28.11.', 'heute'], ['So., 29.11.', null], ['Mo., 30.11.', 'ICON-EU']]);
  assert.deepEqual(w.days.rows.map((r) => [r.label, ...r.cells]), [
    ['Neuschnee laut Modell', nb('0 cm'), nb('0 cm'), nb('1,9 cm')],
    ['Temperatur', nb('−11 bis −6 °C'), nb('−11 bis −1 °C'), nb('−8 bis −3 °C')],
    ['Nullgradgrenze', nb('830 bis 2.470 m'), nb('1.888 bis 2.720 m'), nb('1.060 bis 1.750 m')],
    ['Schneefallgrenze', '–', '–', nb('1.220 bis 1.290 m')],
    ['Wind auf etwa 3.000 m (700 hPa)', nb('bis 24 km/h aus O'), nb('bis 24 km/h aus NW'), nb('bis 22 km/h aus NW')],
    ['Bewölkung', nb('im Mittel 46 %'), nb('im Mittel 66 %'), nb('im Mittel 93 %')],
  ]);
});

test('region and tour weather show the coverage of the available forecast hours', () => {
  const regionId = 'DE-BY-42';
  const { state, data } = scene({ tourId: ROTWAND, state: { regionId } });
  const forecastAt = (now, hourly = series.rotwand) => {
    state.now = now;
    const summary = summarizeWeather(hourly, now);
    data.card.weather = summary;
    data.weatherByRegion[regionId] = summary;
    const vm = buildViewModel(state, data);
    return { region: vm.bulletin.detail.weather, tour: vm.card.weather };
  };
  const full = forecastAt(NOW);
  assert.deepEqual(full.region.rows.slice(-2).map((row) => row.label), [
    'Neuschnee laut Modell, 24 h', 'Neuschnee laut Modell, 48 h',
  ]);
  assert.deepEqual(full.tour.windows.cols, ['nächste 24 h', 'nächste 48 h']);

  // The recorded series ends on December 1 at 23:00 UTC, 31 hours after this view.
  const partial = forecastAt(new Date('2026-11-30T16:00:00Z'));
  assert.deepEqual(partial.region.rows.slice(-2).map((row) => row.label), [
    'Neuschnee laut Modell, 24 h', 'Neuschnee laut Modell, 31 von 48 h',
  ]);
  assert.deepEqual(partial.tour.windows.cols, ['nächste 24 h', '31 von 48 h']);

  // Other quantities still cover 48 hours when almost all snowfall observations are missing.
  const hourly = structuredClone(series.rotwand);
  hourly.snowfall_cm = hourly.time.map((t) => t === Math.ceil(NOW.getTime() / 3600000) * 3600 ? 0 : null);
  const sparse = forecastAt(NOW, hourly);
  assert.deepEqual(sparse.tour.windows.cols, ['nächste 24 h', 'nächste 48 h']);
  assert.deepEqual(sparse.tour.windows.rows.find((row) => row.id === 'newSnow').cells, [
    nb('0 cm') + ' (1 von 24 h)', nb('0 cm') + ' (1 von 48 h)',
  ]);
  assert.deepEqual(sparse.region.rows.slice(-2).map((row) => row.label), [
    'Neuschnee laut Modell, 1 von 24 h', 'Neuschnee laut Modell, 1 von 48 h',
  ]);

  hourly.snowfall_cm.fill(null);
  const noSnowData = forecastAt(NOW, hourly);
  assert.deepEqual(noSnowData.tour.windows.rows.find((row) => row.id === 'newSnow').cells, ['–', '–']);
  assert.deepEqual(noSnowData.region.rows.slice(-2).map((row) => row.value), ['–', '–']);

  // The final recorded hour still has current and daily figures. Both future windows are empty.
  const atEnd = forecastAt(new Date(series.rotwand.time.at(-1) * 1000));
  assert.ok(atEnd.tour.now);
  assert.ok(atEnd.tour.days.cols.length);
  assert.deepEqual(atEnd.tour.windows.cols, ['24 h · Keine Daten', '48 h · Keine Daten']);
  assert.deepEqual(atEnd.region.rows.slice(-2), [
    { label: 'Neuschnee laut Modell, 24 h · Keine Daten', value: '–' },
    { label: 'Neuschnee laut Modell, 48 h · Keine Daten', value: '–' },
  ]);

  const empty = forecastAt(new Date('2026-12-03T16:00:00Z'));
  assert.equal(empty.tour.noneText, 'Keine Daten');
  assert.equal(empty.tour.windows, null);
  assert.equal(empty.region.source, 'Keine Daten');
  assert.deepEqual(empty.region.rows, []);
});

test('card weather: missing figures print a dash, a dry forecast hides the snowfall line, no weather says so', () => {
  const { state, data } = scene({ tourId: ROTWAND });
  data.card = structuredClone(data.card);
  const empty = summarizeWeather({}, NOW);
  data.card.weather = { ...empty, current: weather.current };
  const w = buildViewModel(state, data).card.weather;
  assert.ok(w.now);
  assert.deepEqual(w.windows.cols, ['24 h · Keine Daten', '48 h · Keine Daten']);
  assert.ok(w.windows.rows.every((r) => r.cells.every((c) => c === '–')));
  assert.ok(!w.windows.rows.some((r) => r.label === 'Schneefallgrenze'));
  assert.deepEqual(w.days.cols, []);
  assertClean(w, 'empty weather');

  data.card.weather = null;
  const none = buildViewModel(state, data).card.weather;
  assert.equal(none.noneText, 'Keine Daten');
  assert.equal(none.windows, null);
});

test('card: while the card data belongs to another tour only the tour facts and the profile are shown', () => {
  const { state, data } = scene({ tourId: ROTWAND });
  state.tourId = REIBN;
  const card = buildViewModel(state, data).card;
  assert.equal(card.name, 'Große Reibn');
  assert.ok(card.profile.line.length > 0);
  assert.equal(card.avalanche, null);
  assert.equal(card.snow, null);
  assert.equal(card.weather, null);
  assert.equal(card.terrain, null);
  assert.equal(card.pending, true);
});

// --- station, readout, footer ---------------------------------------------------------------------

test('station detail: readings with the wind labelled as 3-hour values', () => {
  const brauneck = stations.find((s) => s.wind_kmh !== null && s.gust_kmh !== null && s.hs_cm !== null && s.regionId);
  const vm = vmOf({ state: { stationId: brauneck.id } });
  const s = vm.station;
  assert.equal(s.id, brauneck.id);
  assert.equal(s.name, brauneck.name);
  const rows = Object.fromEntries(s.rows.map((r) => [r.label, r.value]));
  assert.equal(rows.Betreiber, brauneck.operator);
  assert.ok(rows['Höhe'].endsWith('\u00a0m'));
  assert.ok(rows['Schneehöhe'].endsWith('\u00a0cm'));
  assert.ok('Wind, 3-Stunden-Mittel' in rows && 'Böen, 3-Stunden-Maximum' in rows && 'Lufttemperatur' in rows);
  assert.match(rows['Wind, 3-Stunden-Mittel'], /km\/h aus (N|NO|O|SO|S|SW|W|NW)$|^windstill$/);
  assert.deepEqual(s.changes.map((c) => c.label), ['24 h', '48 h', '72 h']);
  assert.ok(s.changes.every((c) => /^[+−±]\d+\u00a0cm$|^–$/.test(c.value)), JSON.stringify(s.changes));
  assert.match(s.readingText, /^Messwert (vor \d+\u00a0(min|h)|gerade eben), \d\d:\d\d\u00a0Uhr$/);
  assert.equal(vmOf({}).station, null);
});

test('station detail: missing readings print a dash; an unknown id is reported', () => {
  const sparse = stations.find((s) => s.hs_cm === null && s.wind_kmh === null);
  const s = vmOf({ state: { stationId: sparse.id } }).station;
  const rows = Object.fromEntries(s.rows.map((r) => [r.label, r.value]));
  assert.equal(rows['Schneehöhe'], '–');
  assert.equal(rows['Wind, 3-Stunden-Mittel'], '–');
  assertClean(s, 'sparse station');
  const gone = vmOf({ state: { stationId: 'nope' } }).station;
  assert.equal(gone.missing, true);
  assert.equal(gone.note, 'Die Station ist im aktuellen Datenstand nicht enthalten.');
});

test('hover readout: terrain, region, both periods and the snow estimate at the point', () => {
  const set = bulletin('2026-04-08');
  const region = regions.find((r) => r.id === 'DE-BY-30');
  const hover = { ele_m: 2100, slopeDeg: 34.2, steepDeg: 38, aspectDeg: 44, regionIndex: region.index, inBavaria: true, x: region.center[0], z: region.center[1] };
  const vm = vmOf({ set, now: during(set), state: { hover } });
  assert.deepEqual(vm.readout.items.map((i) => [i.label, i.value]), [
    ['Höhe', nb('2.100 m')],
    ['Neigung', '34° (bis 38°)'],
    ['Exposition', 'NO'],
    ['Region', 'Werdenfelser Alpen'],
    ['Gefahrenstufe', 'vorm. 2, nachm. 3'],
    ['Schnee, Schätzung', vm.readout.items.at(-1).value],
  ]);
  assert.match(vm.readout.items.at(-1).value, /^etwa \d+\u00a0cm$/);
  assert.deepEqual(vm.readout.items.find((i) => i.id === 'danger').marks.map((m) => m.rating), [2, 3]);

  const same = vmOf({ set: bulletin('2026-02-15'), state: { hover: { ...hover, ele_m: 1200, slopeDeg: 1, steepDeg: 1 } } }).readout;
  assert.equal(same.items.find((i) => i.id === 'danger').value, '1 gering');
  assert.equal(same.items.find((i) => i.id === 'aspect').value, 'flach');
  assert.equal(same.items.find((i) => i.id === 'slope').value, '1°');
});

test('hover readout: outside the regions there is no rating; without a position there is no snow figure', () => {
  const set = bulletin('2026-02-15');
  const out = vmOf({ set, state: { hover: { ele_m: 900, slopeDeg: 12, steepDeg: 14, aspectDeg: 180, regionIndex: 0, inBavaria: false } } }).readout;
  assert.deepEqual(out.items.map((i) => i.id), ['ele', 'slope', 'aspect', 'region']);
  assert.equal(out.items.at(-1).value, 'außerhalb Bayerns');
  const flat = vmOf({ set, state: { hover: { ele_m: 600, slopeDeg: 0, steepDeg: 0, aspectDeg: 0, regionIndex: 0, inBavaria: true } } }).readout;
  assert.equal(flat.items.at(-1).value, 'außerhalb der Warnregionen');
  assert.equal(vmOf({}).readout, null);
});

test('footer: the standing note and the sources with the attributions from the data', () => {
  const f = vmOf({}).footer;
  assert.equal(f.note, 'Orientierungshilfe. Die Anwendung ersetzt weder den amtlichen Lawinenlagebericht noch die eigene Beurteilung vor Ort.');
  assert.equal(f.sourcesTitle, 'Quellen und Lizenzen');
  assert.deepEqual(f.sources, [
    'Geländemodell: Mapterhorn',
    regionsDoc.attribution,
    'Routen und Gipfel: © OpenStreetMap-Mitwirkende (ODbL)',
    'Lawinenlagebericht: Lawinenwarndienst Bayern',
    'Messstationen: avalanche.report / Lawinenwarndienste',
    'Wetter: Open-Meteo (CC BY 4.0), DWD ICON-D2',
    'Luftbild: Bayerische Vermessungsverwaltung – www.geodaten.bayern.de (CC BY 4.0)',
  ]);
});

// --- strings --------------------------------------------------------------------------------------

test('every string key that an app module reads from S exists', async () => {
  const { S } = await import('../src/app/strings.de.js');
  const { readdirSync, existsSync } = await import('node:fs');
  const files = ['src/main.js', ...['src/app', 'src/app/ui'].flatMap((dir) => readdirSync(resolve(root, dir)).filter((f) => f.endsWith('.js')).map((f) => `${dir}/${f}`))]
    .filter((file) => existsSync(resolve(root, file)));
  assert.ok(files.length > 10);
  for (const file of files) {
    const source = readFileSync(resolve(root, file), 'utf8');
    for (const [, path] of source.matchAll(/(?<![\w.$])S\.([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)/g)) {
      let value = S;
      for (const key of path.split('.')) {
        if (typeof value === 'string' || typeof value === 'function') break; // a method of the text, not a key
        assert.ok(value !== null && typeof value === 'object' && key in value, `${file}: S.${path} is not defined`);
        value = value[key];
      }
    }
  }
  assert.equal(S.app.loadFailed('x'), 'Die Anwendung konnte nicht starten: x');
  assert.equal(typeof S.app.refreshFailed, 'string');
});

// --- robustness -----------------------------------------------------------------------------------

test('an empty state and empty data give a complete view model without throwing', () => {
  for (const [state, data] of [[{}, {}], [null, null], [undefined, undefined], [{ sources: {}, layers: null, filter: 5, hover: {} }, { regions: null, tours: null, stations: null }]]) {
    const vm = buildViewModel(state, data);
    assert.deepEqual(Object.keys(vm), ['header', 'bulletin', 'layers', 'tours', 'card', 'station', 'readout', 'footer']);
    assert.equal(vm.header.title, 'Skitouren Bayern');
    assert.equal(vm.bulletin.regions.length, 0);
    assert.equal(vm.tours.emptyText, 'Keine Touren geladen.');
    assert.equal(vm.card, null);
    assertClean(vm, 'empty');
  }
});

test('no view model ever prints null, NaN, undefined or Infinity', () => {
  const sets = { feb: bulletin('2026-02-15'), mar: bulletin('2026-03-26'), apr8: bulletin('2026-04-08'), apr13: bulletin('2026-04-13'), apr25: bulletin('2026-04-25') };
  const region = regions[3];
  const hover = { ele_m: 1800, slopeDeg: 31, steepDeg: 36, aspectDeg: 300, regionIndex: region.index, inBavaria: true, x: region.center[0], z: region.center[1] };
  for (const [name, set] of Object.entries(sets)) {
    for (const period of ['am', 'pm']) {
      for (const tourId of [ROTWAND, REIBN, tours[0].id, tours[30].id]) {
        const vm = vmOf({ set: shifted(set), tourId, state: { period, regionId: region.id, stationId: stations[5].id, hover } });
        assertClean(vm, `${name} ${period} ${tourId}`);
      }
    }
  }
  for (const tour of tours) assertClean(vmOf({ tourId: tour.id }), tour.id);
});

test('buildViewModel is pure: same input, same output, inputs untouched', () => {
  const set = shifted(bulletin('2026-04-08'));
  const { state, data } = scene({ set, tourId: ROTWAND, state: { regionId: 'DE-BY-42', filter: { q: 'rot' } } });
  const before = JSON.stringify([state, { ...data, snowModel: null }]);
  const a = buildViewModel(state, data);
  const b = buildViewModel(state, data);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify([state, { ...data, snowModel: null }]), before);
});

test('buildViewModel is cheap enough to run on every pointer move', () => {
  const set = shifted(bulletin('2026-04-08'));
  const { state, data } = scene({ set, tourId: REIBN, state: { regionId: 'DE-BY-60' } }); // the longest route
  buildViewModel(state, data);
  const t0 = performance.now();
  const runs = 50;
  for (let i = 0; i < runs; i++) buildViewModel({ ...state, hover: { ele_m: 1000 + i, slopeDeg: 20, steepDeg: 25, aspectDeg: i, regionIndex: 10, inBavaria: true } }, data);
  const ms = (performance.now() - t0) / runs;
  assert.ok(ms < 8, `one view model takes ${ms.toFixed(2)} ms`);
});
