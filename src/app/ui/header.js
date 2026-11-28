// Header: title, today's date, refresh, and one line per data source with its state and "Stand".

import { h, s, setText, setAttr, show, changed, keyed } from './dom.js';
import { icon } from './icons.js';

export function createHeader({ onAction }) {
  const title = h('h1', { class: 'hdr-title' });
  const date = h('p', { class: 'hdr-date' });
  const refreshLabel = h('span', { class: 'btn-label' });
  const refresh = h('button', { class: 'btn btn-quiet hdr-refresh', type: 'button', 'data-fid': 'refresh', onclick: () => onAction({ type: 'refresh' }) }, icon('refresh'), refreshLabel);
  const sources = h('ul', { class: 'src-list' });
  // A ridge line instead of a ruler between the title and the data sources.
  const ridge = s('svg', { class: 'hdr-ridge', viewBox: '0 0 308 14', preserveAspectRatio: 'none', 'aria-hidden': 'true', focusable: 'false' },
    s('path', { d: 'M0 12h22l9-5 6 3 11-8 8 6 7-3 12 7h30l8-4 9 4 14-9 7 5 10-7 13 11h26l10-6 8 4 9-7 12 9h37' }));
  const el = h('header', { class: 'hdr glass' },
    h('div', { class: 'hdr-top' }, h('div', { class: 'hdr-brand' }, title, date), refresh),
    ridge,
    sources);

  function createChip() {
    const li = h('li', { class: 'src' },
      h('span', { class: 'src-dot', 'aria-hidden': 'true' }),
      h('span', { class: 'src-name' }),
      h('span', { class: 'src-state' }),
      h('span', { class: 'src-stand' }),
      h('span', { class: 'src-detail' }));
    return li;
  }

  function updateChip(li, src) {
    if (!changed(li, 'src', src)) return;
    const [, name, state, stand, detail] = li.children;
    li.dataset.tone = src.tone;
    setText(name, src.label);
    setText(state, src.stateText);
    setText(stand, src.standText);
    setText(detail, src.detail ?? '');
    show(detail, !!src.detail);
  }

  return {
    el,
    update(vm) {
      if (!changed(el, 'vm', vm)) return;
      setText(title, vm.title);
      setText(date, vm.dateText);
      setText(refreshLabel, vm.refresh.label);
      refresh.classList.toggle('is-busy', vm.refresh.busy);
      setAttr(refresh, 'aria-busy', vm.refresh.busy ? 'true' : null);
      setAttr(refresh, 'title', vm.refresh.busy ? vm.refresh.busyLabel : null);
      setAttr(sources, 'aria-label', vm.sourcesLabel);
      keyed(sources, vm.sources, (src) => src.id, createChip, updateChip);
    },
  };
}
