// Hover readout (what lies under the pointer) and the footer with sources and the standing note.

import { h, setText, show, changed, keyed, replaceKeeping } from './dom.js';
import { dangerChip } from './charts.js';

export function createReadout() {
  const items = h('dl', { class: 'readout-items' });
  const el = h('div', { class: 'readout glass', hidden: true }, items);

  function createItem() {
    const label = h('dt');
    const value = h('span', { class: 'num' });
    const marks = h('span', { class: 'readout-marks' });
    const item = h('div', { class: 'readout-item' }, label, h('dd', null, marks, value));
    item.refs = { label, value, marks };
    return item;
  }

  function updateItem(item, it) {
    if (!changed(item, 'it', it)) return;
    const { label, value, marks } = item.refs;
    setText(label, it.label);
    setText(value, it.value);
    marks.replaceChildren(...(it.marks ?? []).map(dangerChip));
    item.dataset.item = it.id;
  }

  return {
    el,
    update(vm) {
      show(el, !!vm);
      if (!vm || !changed(el, 'vm', vm)) return;
      el.setAttribute('aria-label', vm.title);
      keyed(items, vm.items, (it) => it.id, createItem, updateItem);
    },
  };
}

export function createFooter() {
  const note = h('p', { class: 'foot-note' });
  const summary = h('summary', { 'data-fid': 'sources' });
  const list = h('ul', { class: 'foot-sources' });
  const sources = h('details', { class: 'foot-src' }, summary, list);
  const el = h('footer', { class: 'foot glass' }, note, sources);

  return {
    el,
    /** The standing note; on small screens it moves into the sheet so it is always visible. */
    note,
    /** The collapsible list of sources and licences. */
    sources,
    update(vm) {
      if (!changed(el, 'vm', vm)) return;
      setText(note, vm.note);
      setText(summary, vm.sourcesTitle);
      replaceKeeping(list, vm.sources.map((line) => h('li', { text: line })));
    },
  };
}
