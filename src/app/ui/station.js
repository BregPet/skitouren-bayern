// Detail of one weather station (state.stationId): readings, changes of the snow depth, age.

import { h, setText, setAttr, show, changed, replaceKeeping, figure, nextId } from './dom.js';
import { icon } from './icons.js';

export function createStationPanel({ onAction }) {
  const headingId = nextId('station');
  const eyebrow = h('p', { class: 'eyebrow' });
  const name = h('h2', { class: 'station-name', id: headingId });
  const close = h('button', { class: 'icon-btn', type: 'button', 'data-fid': 'station-close', onclick: () => onAction({ type: 'station', id: null }) }, icon('close'));
  const body = h('div', { class: 'panel-body station-body' });
  const el = h('section', { class: 'panel glass panel-station', 'data-panel': 'station', 'aria-labelledby': headingId, hidden: true },
    h('div', { class: 'panel-head' }, h('div', null, eyebrow, name), close), body);

  function nodes(vm) {
    if (vm.missing) return [h('p', { class: 'hint', text: vm.note })];
    return [
      h('div', { class: 'station-top' },
        h('div', { class: 'station-hs' }, h('p', { class: 'eyebrow', text: vm.hs.label }), figure(vm.hs.value, 'fig fig-xl')),
        h('dl', { class: 'station-changes', 'aria-label': vm.changesLabel }, vm.changes.map((c) => h('div', null, h('dt', { text: c.label }), h('dd', { class: 'num', text: c.value }))))),
      h('p', { class: 'hint station-changes-label', text: vm.changesLabel }),
      h('dl', { class: 'kv' }, vm.rows.filter((row) => row.id !== 'hs').map((row) => [h('dt', { text: row.label }), h('dd', { class: 'num', text: row.value })])),
      h('p', { class: 'hint', text: vm.readingText }),
    ];
  }

  return {
    el,
    update(vm) {
      show(el, !!vm);
      if (!vm || !changed(el, 'vm', vm)) return;
      setText(eyebrow, vm.title);
      setText(name, vm.name);
      setAttr(close, 'aria-label', vm.closeLabel);
      setAttr(close, 'title', vm.closeLabel);
      replaceKeeping(body, nodes(vm));
    },
  };
}
