// Review page for the curated tour set (public/data/static/tours.json): one card per tour, grouped
// by region from west to east. Each card shows the line and its variants north-up with a scale bar,
// the elevation profile, the key figures, the kind, the QA notes of the bake, and the links.
//   ?flags=1   only tours with QA notes
// The profile and the key figures come from the app's own view model, so this page shows them the
// way the tour card does.

import { loadJson } from '../src/app/data.js';
import { toModel } from '../src/geo/mercator.js';
import { buildViewModel } from '../src/app/viewmodel.js';
import { profileChart } from '../src/app/ui/charts.js';
import { h, s } from '../src/app/ui/dom.js';
import { icon } from '../src/app/ui/icons.js';
import { NBSP, fmtInt, fmtPercent, fmtAscent } from '../src/app/format.js';
import { KIND_NAMES } from '../src/app/strings.de.js';

// German labels of this page (the app's own strings live in src/app/strings.de.js).
const L = {
  title: 'Tourenauswahl prüfen',
  lead: 'Alle Touren, die aus OpenStreetMap übernommen wurden, nach Region von West nach Ost. Jede Karte zeigt die Linie genordet mit Maßstab, das Höhenprofil und die Hinweise aus der Aufbereitung. Die Auswahl wird in data/tours.curated.json gepflegt, danach npm run bake:tours.',
  summary: { tours: 'Touren', flagged: 'mit Hinweisen', variants: 'mit Varianten', bergfex: 'mit Bergfex-Link', noDifficulty: 'ohne Schwierigkeit' },
  onlyFlagged: 'nur Touren mit Hinweisen',
  shown: (n, total) => (n === total ? `${total} Touren` : `${n} von ${total} Touren`),
  regionCount: (n) => (n === 1 ? '1 Tour' : `${n} Touren`),
  regionNone: 'Keine Tour in dieser Region.',
  noRegion: 'Ohne Region',
  osmName: (name) => `Name in OpenStreetMap: ${name}`,
  noDifficulty: 'ohne Angabe',
  facts: { descent: 'Abstieg', regions: 'Regionen', variants: 'Varianten', points: 'Punkte der Linie' },
  outside: 'außerhalb',
  mapLabel: (name) => `Linie der Tour ${name}, Norden oben`,
  mapKey: { start: 'Start', summit: 'höchster Punkt', variant: 'Variante' },
  noFlags: 'keine Hinweise',
  flags: {
    loop: 'Rundkurs',
    'variants-long': 'lange Varianten',
    'bridged-gap': 'Lücke überbrückt',
    'piste-tour': 'verläuft auf Pisten',
    'multi-fragment': 'aus mehreren Stücken',
    fixme: 'fixme-Vermerk in OpenStreetMap',
    short: 'kurz',
    unnamed: 'ohne Namen',
    'mostly-abroad': 'überwiegend im Ausland',
    'outside-regions': 'außerhalb der Warnregionen',
    'duplicate-of': 'Dublette von',
    'part-of': 'Teil von',
    'child-of': 'Teil einer Sammelrelation',
    descent: 'Abfahrt',
  },
  gaps: (n) => `Überbrückte Lücken: ${n}`,
  fragments: (n) => `Nicht verbundene Stücke: ${n}`,
  mode: { summit: 'Linie vom tiefsten Ende bis zum höchsten Punkt', full: 'Linie in voller Länge' },
  selectedBy: { rule: 'nach Regel aufgenommen', 'included by hand': 'von Hand aufgenommen' },
  selectedOther: (reason) => `Aufnahme: ${reason}`,
  osm: 'OpenStreetMap',
  bergfex: 'Bergfex',
  bergfexMissing: 'Bergfex-Link nicht eingetragen',
  error: (message) => `Die Touren konnten nicht geladen werden: ${message}`,
};

const MAP = { width: 340, height: 200, pad: 18 };
const SCALE_STEPS_M = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];

const flagText = (flag) => {
  const [name, detail] = String(flag).split(':');
  const label = L.flags[name] ?? name;
  return detail ? `${label} ${detail}` : label;
};

/** North-up drawing of the line and its variants with start, highest point and a scale bar. */
function tourMap(tour) {
  const project = ([lon, lat]) => toModel(lon, lat); // x east, z south: already "north up" on screen
  const line = tour.line.map(project);
  const variants = (tour.variants ?? []).map((v) => v.map(project));
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of [line, ...variants].flat()) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    z0 = Math.min(z0, z);
    z1 = Math.max(z1, z);
  }
  const innerW = MAP.width - 2 * MAP.pad;
  const innerH = MAP.height - 2 * MAP.pad - 12; // room for the scale bar
  const scale = Math.min(innerW / Math.max(x1 - x0, 1), innerH / Math.max(z1 - z0, 1)); // px per metre
  const offX = MAP.pad + (innerW - (x1 - x0) * scale) / 2;
  const offY = MAP.pad + (innerH - (z1 - z0) * scale) / 2;
  const at = ([x, z]) => [offX + (x - x0) * scale, offY + (z - z0) * scale];
  const path = (points) => points.map((p, i) => {
    const [x, y] = at(p);
    return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join('');

  const svg = s('svg', { class: 'qa-map', viewBox: `0 0 ${MAP.width} ${MAP.height}`, role: 'img', 'aria-label': L.mapLabel(tour.name) });
  for (const v of variants) svg.append(s('path', { class: 'variant', d: path(v) }));
  svg.append(s('path', { class: 'line-casing', d: path(line) }), s('path', { class: 'line', d: path(line) }));

  const [sx, sy] = at(toModel(tour.start.lon, tour.start.lat));
  svg.append(s('circle', { class: 'start', cx: sx.toFixed(1), cy: sy.toFixed(1), r: 3.4 }));
  if (tour.summit) {
    const [px, py] = at(toModel(tour.summit.lon, tour.summit.lat));
    svg.append(s('path', { class: 'summit', d: `M${px.toFixed(1)} ${(py - 5).toFixed(1)}l4.6 8h-9.2z` }));
  }

  // Scale bar: the longest round length that stays under a quarter of the width.
  const metres = SCALE_STEPS_M.filter((m) => m * scale <= MAP.width * 0.28).at(-1) ?? SCALE_STEPS_M[0];
  const barW = metres * scale;
  const by = MAP.height - 10;
  svg.append(
    s('path', { class: 'scale', d: `M${MAP.pad} ${by - 3}v3h${barW.toFixed(1)}v-3` }),
    s('text', { x: MAP.pad + barW + 5, y: by + 1, text: metres >= 1000 ? `${fmtInt(metres / 1000)}${NBSP}km` : `${fmtInt(metres)}${NBSP}m` }),
  );
  // North arrow
  const nx = MAP.width - 14;
  svg.append(s('path', { class: 'north-arrow', d: `M${nx} 9l3.4 8.5-3.4-2-3.4 2z` }), s('text', { class: 'north', x: nx, y: 27, 'text-anchor': 'middle', text: 'N' }));
  return svg;
}

/** What the marks on the map mean. */
function mapKey(tour) {
  const mark = (child) => s('svg', { class: 'qa-map qa-key-mark', viewBox: '0 0 16 10', width: 16, height: 10, 'aria-hidden': 'true' }, child);
  const item = (child, label) => h('span', { class: 'qa-key-item' }, mark(child), label);
  return h('p', { class: 'qa-key' },
    item(s('circle', { class: 'start', cx: 8, cy: 5, r: 3 }), L.mapKey.start),
    tour.summit ? item(s('path', { class: 'summit', d: 'M8 1l4.4 7.6H3.6z' }), L.mapKey.summit) : null,
    tour.variants?.length ? item(s('path', { class: 'variant', d: 'M1 5h14' }), L.mapKey.variant) : null);
}

function tourCard(tour, regions, regionName) {
  const now = new Date(0);
  const card = buildViewModel({ now, tourId: tour.id }, { tours: [tour], regions }).card;
  const flags = tour.qa?.flags ?? [];
  const shares = Object.entries(tour.regions ?? {}).sort((a, b) => b[1] - a[1]);
  const inside = shares.reduce((sum, [, share]) => sum + share, 0);
  const regionText = [
    ...shares.map(([id, share]) => `${regionName(id)} ${fmtPercent(share)}`),
    ...(inside < 0.995 ? [`${L.outside} ${fmtPercent(1 - inside)}`] : []),
  ].join(', ');
  const facts = [
    ...card.facts.filter((f) => f.id !== 'kind'),
    { label: L.facts.regions, value: regionText },
    ...(tour.variants?.length ? [{ label: L.facts.variants, value: fmtInt(tour.variants.length) }] : []),
    { label: L.facts.points, value: fmtInt(tour.line.length) },
  ];
  const qa = tour.qa ?? {};
  const meta = [
    L.mode[qa.mode] ?? qa.mode,
    L.selectedBy[qa.selectedBy] ?? (qa.selectedBy ? L.selectedOther(qa.selectedBy) : null),
    qa.gaps ? L.gaps(qa.gaps) : null,
    qa.fragments ? L.fragments(qa.fragments) : null,
  ].filter(Boolean);

  return h('article', { class: `qa-card${flags.length ? ' has-flags' : ''}`, id: tour.id.replace(/[^\w-]/g, '-') },
    h('div', { class: 'qa-card-head' },
      h('h3', { class: 'qa-name', text: tour.name }),
      h('span', { class: 'qa-kind' }, icon(tour.kind in KIND_NAMES ? tour.kind : 'gipfel', 12), KIND_NAMES[tour.kind] ?? tour.kind),
      tour.osmName && tour.osmName !== tour.name ? h('p', { class: 'qa-osm-name', text: L.osmName(tour.osmName) }) : null),
    h('div', { class: 'qa-figure' }, tourMap(tour), mapKey(tour)),
    profileChart(card.profile),
    h('dl', { class: 'qa-facts' }, facts.map((fact) => h('div', null, h('dt', { text: fact.label }), h('dd', { text: fact.value })))),
    h('div', { class: 'qa-flags' }, flags.length ? flags.map((flag) => h('span', { class: 'qa-flag', text: flagText(flag) })) : h('span', { class: 'qa-ok', text: L.noFlags })),
    h('div', { class: 'qa-meta' }, meta.map((line) => h('span', { text: line }))),
    h('div', { class: 'qa-links' },
      tour.osm_url ? h('a', { href: tour.osm_url, target: '_blank', rel: 'noopener noreferrer' }, L.osm, icon('external', 12)) : null,
      tour.bergfex_url
        ? h('a', { href: tour.bergfex_url, target: '_blank', rel: 'noopener noreferrer' }, L.bergfex, icon('external', 12))
        : h('span', { class: 'missing', text: L.bergfexMissing }),
      h('span', { class: 'qa-id', text: tour.id })));
}

async function main() {
  const root = document.getElementById('qa');
  const base = new URL('../data/static/', location.href).href;
  const [regionsDoc, tours] = await Promise.all([loadJson(`${base}regions.json`), loadJson(`${base}tours.json`)]);
  const regions = regionsDoc.regions;
  const nameOf = new Map(regions.map((r) => [r.id, r.name]));
  const regionName = (id) => nameOf.get(id) ?? id;
  const collator = new Intl.Collator('de');
  const byName = (a, b) => collator.compare(a.name, b.name);

  const flagged = tours.filter((t) => t.qa?.flags?.length);
  const summary = [
    [L.summary.tours, tours.length],
    ...Object.entries(KIND_NAMES).map(([kind, label]) => [label, tours.filter((t) => t.kind === kind).length]),
    [L.summary.flagged, flagged.length],
    [L.summary.variants, tours.filter((t) => t.variants?.length).length],
    [L.summary.noDifficulty, tours.filter((t) => !t.difficulty).length],
    [L.summary.bergfex, tours.filter((t) => t.bergfex_url).length],
  ];

  const only = h('input', { type: 'checkbox', checked: new URLSearchParams(location.search).has('flags') });
  const count = h('span', { class: 'qa-count' });
  const groups = [...regions.map((r) => ({ id: r.id, name: r.name, tours: tours.filter((t) => t.regionId === r.id).sort(byName) })),
    { id: 'none', name: L.noRegion, tours: tours.filter((t) => !nameOf.has(t.regionId)).sort(byName) }]
    .filter((g) => g.id !== 'none' || g.tours.length);

  const sections = groups.map((group) => {
    const cards = group.tours.map((tour) => ({ tour, el: tourCard(tour, regions, regionName) }));
    const meta = h('span', { class: 'qa-region-meta' });
    const empty = h('p', { class: 'qa-empty', text: L.regionNone, hidden: true });
    const el = h('section', { class: 'qa-region', id: `region-${group.id}` },
      h('div', { class: 'qa-region-head' }, h('h2', { class: 'qa-region-name', text: group.name }), meta),
      empty,
      h('div', { class: 'qa-grid' }, cards.map((c) => c.el)));
    return { group, cards, meta, empty, el };
  });

  function apply() {
    let shown = 0;
    for (const section of sections) {
      let n = 0;
      for (const { tour, el } of section.cards) {
        const visible = !only.checked || (tour.qa?.flags?.length ?? 0) > 0;
        el.hidden = !visible;
        if (visible) n++;
      }
      section.meta.textContent = L.regionCount(n);
      section.empty.hidden = n > 0;
      shown += n;
    }
    count.textContent = L.shown(shown, tours.length);
  }
  only.addEventListener('change', apply);

  root.replaceChildren(
    h('header', { class: 'qa-head' },
      h('h1', { class: 'qa-title', text: L.title }),
      h('p', { class: 'qa-lead', text: L.lead }),
      h('dl', { class: 'qa-summary' }, summary.map(([label, value]) => h('div', null, h('dt', { text: label }), h('dd', { text: fmtInt(value) }))))),
    h('div', { class: 'qa-tools' },
      h('nav', { class: 'qa-nav', 'aria-label': 'Regionen' }, sections.map((sec) => h('a', { href: `#region-${sec.group.id}`, text: `${sec.group.name} · ${sec.group.tours.length}` }))),
      h('label', { class: 'qa-check' }, only, L.onlyFlagged),
      count),
    ...sections.map((sec) => sec.el));
  apply();
  document.title = `ready=1 tours=${tours.length} flagged=${flagged.length} ascentMax=${fmtAscent(Math.max(...tours.map((t) => t.ascent_m)))}`;
  const result = h('div', { id: 'result', hidden: true, text: document.title });
  document.body.append(result);
  document.title = L.title;
}

main().catch((error) => {
  console.error(error);
  document.getElementById('qa').replaceChildren(h('p', { class: 'qa-lead qa-error', text: L.error(error.message) }));
  document.body.append(h('div', { id: 'result', hidden: true, text: `ready=0 error="${error.message}"` }));
});
