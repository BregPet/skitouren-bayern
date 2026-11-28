// Tourenkarte: the facts for one tour side by side. Key figures, elevation profile, what the
// bulletin says along the route, snow, weather, links. It prints vm.card; it draws no conclusions.

import { h, setText, setAttr, show, changed, replaceKeeping, figure } from './dom.js';
import { icon } from './icons.js';
import { dangerChip, aspectRose, profileChart } from './charts.js';

const bar = (share) => {
  const fill = h('i');
  fill.style.width = `${Math.round(Math.max(0, Math.min(1, share ?? 0)) * 100)}%`;
  return h('span', { class: 'bar', 'aria-hidden': 'true' }, fill);
};

export function createTourCard({ onAction }) {
  const eyebrow = h('p', { class: 'eyebrow' });
  const name = h('h2', { class: 'card-name', tabIndex: -1 });
  const region = h('p', { class: 'card-region' });
  const close = h('button', { class: 'icon-btn', type: 'button', 'data-fid': 'card-close', onclick: () => onAction({ type: 'tour', id: null }) }, icon('close'));
  const flyLabel = h('span', { class: 'btn-label' });
  // While the flight runs the button stays focusable (aria-disabled, not disabled) and ignores clicks.
  const fly = h('button', {
    class: 'btn btn-primary', type: 'button', 'data-fid': 'card-fly',
    onclick: () => fly.getAttribute('aria-disabled') !== 'true' && onAction({ type: 'fly-tour' }),
  }, icon('play', 12), flyLabel);
  const overviewLabel = h('span', { class: 'btn-label' });
  const overview = h('button', { class: 'btn', type: 'button', 'data-fid': 'card-overview', onclick: () => onAction({ type: 'overview' }) }, icon('overview'), overviewLabel);

  const facts = h('dl', { class: 'facts' });
  const description = h('p', { class: 'card-description' });
  const profile = h('section', { class: 'card-section card-profile' });
  const terrain = h('section', { class: 'card-section card-terrain' });
  const avalanche = h('section', { class: 'card-section card-avalanche' });
  const snow = h('section', { class: 'card-section card-snow' });
  const weather = h('section', { class: 'card-section card-weather' });
  const links = h('section', { class: 'card-section card-links' });

  const head = h('div', { class: 'card-head' },
    h('div', { class: 'card-heading' }, eyebrow, name, region),
    close,
    h('div', { class: 'card-actions' }, fly, overview));
  const body = h('div', { class: 'card-body' }, facts, description, profile, terrain, avalanche, snow, weather, links);
  const el = h('div', { class: 'card' }, head, body);

  const sectionTitle = (text, extra = null) => h('h3', { class: 'section-title' }, h('span', { text }), extra);

  function profileNodes(p) {
    return [
      sectionTitle(p.title),
      profileChart(p),
      h('p', { class: 'hint profile-key' },
        h('span', { text: p.steepLabel }),
        h('span', { class: 'profile-key-items' }, p.steepLegend.map((entry) => {
          const swatch = h('i', { class: 'key-swatch' });
          swatch.style.background = entry.color;
          return h('span', { class: 'profile-key-item' }, swatch, h('span', { text: entry.label }));
        }))),
      h('p', { class: 'hint', text: p.bandsText }),
    ];
  }

  function terrainNodes(t) {
    return [
      sectionTitle(t.title),
      h('div', { class: 'terrain' },
        h('div', { class: 'terrain-steep' },
          h('p', { class: 'terrain-caption', text: t.corridorTitle }),
          h('dl', { class: 'meter' }, t.rows.map((row) => [
            h('dt', { class: 'num', text: row.label }),
            h('dd', null, bar(row.share), h('span', { class: 'num', text: row.value })),
          ])),
          h('p', { class: 'terrain-max' }, h('span', { text: t.maxOwn.label }), h('span', { class: 'num', text: t.maxOwn.value }))),
        h('figure', { class: 'rose-figure' },
          aspectRose({ route: t.rose.shares }, `${t.rose.title}: ${t.rose.text}`, 76),
          h('figcaption', null, h('span', { class: 'rose-caption', text: t.rose.title }), h('span', { class: 'num', text: t.rose.text })))),
    ];
  }

  function problemNode(p) {
    return h('li', { class: `route-problem${p.hazard ? '' : ' problem-calm'}` },
      h('div', { class: 'route-problem-head' },
        aspectRose(p.rose, p.roseLabel, 52),
        h('div', null,
          h('p', { class: 'problem-name', text: p.name }),
          h('p', { class: 'problem-facts' }, h('span', { text: p.aspectsText }), h('span', { text: p.range })))),
      p.shares
        ? h('dl', { class: 'shares', 'aria-label': p.sharesHeading }, p.shares.map((share) => [
          h('dt', { text: share.label }),
          h('dd', null, bar(share.share), h('span', { class: 'num', text: share.value })),
        ]))
        : null,
      p.notReachedText ? h('p', { class: 'hint', text: p.notReachedText }) : null,
      p.steepestText ? h('p', { class: 'hint', text: p.steepestText }) : null);
  }

  function regionNode(r) {
    return h('div', { class: 'route-region' },
      h('p', { class: 'route-region-name' }, h('span', { text: r.name }), h('span', { class: 'route-region-share', text: r.shareText })),
      r.noBulletinText ? h('p', { class: 'hint', text: r.noBulletinText }) : null,
      r.bands.length ? h('ul', { class: 'route-bands' }, r.bands.map((band) => h('li', null,
        dangerChip(band),
        h('span', { class: 'route-band-text' }, h('span', { class: 'band-level', text: band.level }), h('span', { class: 'band-range', text: band.range })),
        h('span', { class: 'num route-band-share', text: band.shareText })))) : null,
      r.maxText ? h('p', { class: 'hint', text: r.maxText }) : null,
      r.problems.length ? h('ul', { class: 'route-problems' }, r.problems.map(problemNode)) : null,
      r.noProblemsText ? h('p', { class: 'hint', text: r.noProblemsText }) : null);
  }

  function avalancheNodes(a) {
    const status = h('p', { class: 'status-line', text: a.statusText });
    const box = h('div', { class: 'status status-inline' }, status, a.note ? h('p', { class: 'status-note', text: a.note }) : null);
    box.dataset.tone = a.tone;
    const badge = h('span', { class: 'badge', text: a.badge });
    badge.dataset.tone = a.tone;
    return [
      sectionTitle(a.title, badge),
      box,
      a.periods.length ? h('div', { class: `periods periods-${a.periods.length}` }, a.periods.map((period) => h('div', { class: 'period-col' },
        period.title ? h('h4', { class: 'period-title', text: period.title }) : null,
        period.regions.map(regionNode)))) : null,
      a.outsideText ? h('p', { class: 'hint', text: a.outsideText }) : null,
      a.treelineText ? h('p', { class: 'hint', text: a.treelineText }) : null,
      a.roseLegend ? h('p', { class: 'hint', text: a.roseLegend }) : null,
    ];
  }

  function snowNodes(sn) {
    return [
      sectionTitle(sn.title),
      h('div', { class: 'snow' },
        h('div', { class: 'snow-estimate' },
          h('h4', { class: 'mini-title', text: sn.estimateTitle }),
          sn.points.length ? h('dl', { class: 'snow-points' }, sn.points.map((point) => [
            h('dt', null, h('span', { text: point.label }), h('span', { class: 'num dim', text: point.ele })),
            h('dd', null, h('span', { class: 'snow-value num', text: point.value }), point.note ? h('span', { class: 'tag tag-warn', text: point.note }) : null),
          ])) : null,
          sn.noModelText ? h('p', { class: 'hint', text: sn.noModelText }) : null),
        h('div', { class: 'snow-stations' },
          h('h4', { class: 'mini-title', text: sn.stationsTitle }),
          sn.stations.length ? h('ul', { class: 'station-list' }, sn.stations.map((st) => h('li', { class: 'st' },
            h('div', { class: 'st-top' },
              h('button', { class: 'link', type: 'button', 'data-fid': `card-station-${st.id}`, 'aria-label': st.label, onclick: () => onAction({ type: 'station', id: st.id }), text: st.name }),
              h('span', { class: 'st-hs num', text: st.hs })),
            h('dl', { class: 'st-meta' }, [[sn.cols.d24, st.d24], [sn.cols.ele, st.ele], [sn.cols.dist, st.dist], [sn.cols.age, st.age]].map(([label, value]) => h('div', null,
              h('dt', { text: label }), h('dd', { class: 'num', text: value }))))))) : null,
          sn.noStationsText ? h('p', { class: 'hint', text: sn.noStationsText }) : null)),
      sn.errorText ? h('p', { class: 'hint snow-error', text: sn.errorText }) : null,
    ];
  }

  function weatherNodes(w) {
    if (w.noneText) return [sectionTitle(w.title), h('p', { class: 'hint', text: w.noneText })];
    return [
      sectionTitle(w.title),
      w.now ? [
        h('h4', { class: 'mini-title', text: w.now.title }),
        h('dl', { class: 'kv kv-2' }, w.now.facts.map((fact) => [h('dt', { text: fact.label }), h('dd', { class: 'num', text: fact.value })])),
      ] : null,
      w.windows ? h('table', { class: 'table weather-table' },
        h('thead', null, h('tr', null, h('td'), w.windows.cols.map((col) => h('th', { scope: 'col', class: 'r', text: col })))),
        h('tbody', null, w.windows.rows.map((row) => h('tr', null, h('th', { scope: 'row', text: row.label }), row.cells.map((cell) => h('td', { class: 'r num', text: cell })))))) : null,
      w.days && w.days.cols.length ? [
        h('h4', { class: 'mini-title', text: w.days.title }),
        h('table', { class: 'table weather-table days-table' },
          h('thead', null, h('tr', null, h('td'), w.days.cols.map((col) => h('th', { scope: 'col', class: 'r' }, h('span', { text: col.title }), col.tag ? h('span', { class: 'tag', text: col.tag }) : null)))),
          h('tbody', null, w.days.rows.map((row) => h('tr', null, h('th', { scope: 'row', text: row.label }), row.cells.map((cell) => h('td', { class: 'r num', text: cell })))))),
      ] : null,
      h('p', { class: 'hint', text: w.sourceText }),
      h('p', { class: 'hint', text: w.snowText }),
    ];
  }

  function linkNodes(vm) {
    return [
      sectionTitle(vm.linksTitle),
      h('ul', { class: 'links' }, vm.links.map((link) => h('li', null,
        h('a', { href: link.href, target: '_blank', rel: 'noopener noreferrer', 'data-fid': `link-${link.id}` },
          h('span', { text: link.label }), icon('external', 12), h('span', { class: 'sr-only', text: ` (${vm.newTabText})` }))))),
    ];
  }

  let shownId = null;

  return {
    el,
    /** Scroll container of the card, reset when another tour is opened. */
    body,
    update(vm) {
      if (!vm || !changed(el, 'vm', vm)) return;
      const fresh = vm.id !== shownId;
      shownId = vm.id;
      setText(eyebrow, vm.title);
      setText(name, vm.name);
      setText(region, vm.regionText);
      setAttr(close, 'aria-label', vm.closeLabel);
      setAttr(close, 'title', vm.closeLabel);
      setText(flyLabel, vm.fly.label);
      fly.classList.toggle('is-busy', vm.fly.busy);
      setAttr(fly, 'aria-disabled', vm.fly.busy ? 'true' : null);
      setText(overviewLabel, vm.overviewLabel);

      if (changed(facts, 'facts', vm.facts)) {
        replaceKeeping(facts, vm.facts.map((fact) => h('div', { class: `fact fact-${fact.id}` }, h('dt', { text: fact.label }), h('dd', null, figure(fact.value)))));
      }
      setText(description, vm.description ?? '');
      show(description, !!vm.description);
      if (changed(profile, 'p', vm.profile)) replaceKeeping(profile, profileNodes(vm.profile));
      const part = (section, key, value, build) => {
        show(section, !!value);
        if (changed(section, key, value)) replaceKeeping(section, value ? build(value) : []);
      };
      part(terrain, 't', vm.terrain, terrainNodes);
      part(avalanche, 'a', vm.avalanche, avalancheNodes);
      part(snow, 's', vm.snow, snowNodes);
      part(weather, 'w', vm.weather, weatherNodes);
      if (changed(links, 'l', [vm.linksTitle, vm.links, vm.newTabText])) replaceKeeping(links, linkNodes(vm));
      el.classList.toggle('is-pending', vm.pending);
      if (fresh) body.scrollTop = 0; // another tour starts at its top; later updates leave the scroll alone
    },
  };
}
