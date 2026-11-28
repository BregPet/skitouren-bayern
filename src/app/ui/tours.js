// Tour list: search, filters, and the tours grouped by region. Hovering or focusing a row sends
// 'tour-hover', a click selects the tour.

import { h, setText, setAttr, show, changed, keyed, figure, nextId } from './dom.js';
import { icon } from './icons.js';
import { dangerTile, fillTile } from './charts.js';
import { S } from '../strings.de.js';

export function createTourList({ onAction }) {
  const T = S.tours;
  let filter = null; // the filter of the last view model; inputs send a changed copy

  const send = (patch) => onAction({ type: 'filter', filter: { ...filter, ...patch } });
  const numberOf = (input) => (input.value.trim() === '' || !Number.isFinite(Number(input.value)) ? null : Number(input.value));

  const search = h('input', {
    class: 'input', type: 'search', placeholder: T.searchPlaceholder, 'aria-label': T.searchLabel, autocomplete: 'off', spellcheck: false,
    'data-fid': 'tour-search', oninput: () => send({ q: search.value }),
  });

  const select = (label, key) => {
    const id = nextId('filter');
    const control = h('select', { class: 'input', id, 'data-fid': `filter-${key}`, onchange: () => send({ [key]: control.value }) });
    return { control, el: h('div', { class: 'field' }, h('label', { class: 'field-label', htmlFor: id, text: label }), control) };
  };
  const region = select(T.filterRegion, 'region');
  const kind = select(T.filterKind, 'kind');
  const difficulty = select(T.filterDifficulty, 'difficulty');

  const ascentInput = (key, label, placeholder) => {
    const input = h('input', {
      class: 'input num', type: 'number', inputMode: 'numeric', placeholder, 'aria-label': label, 'data-fid': `filter-${key}`,
      oninput: () => send({ [key]: numberOf(input) }),
    });
    return input;
  };
  const ascentMin = ascentInput('ascentMin', T.ascentFromLabel, T.ascentFrom);
  const ascentMax = ascentInput('ascentMax', T.ascentToLabel, T.ascentTo);
  const ascent = h('div', { class: 'field field-ascent' },
    h('span', { class: 'field-label', text: T.filterAscent }),
    h('div', { class: 'range' }, ascentMin, h('span', { class: 'range-dash', 'aria-hidden': 'true', text: '–' }), ascentMax));

  const count = h('p', { class: 'tours-count', 'aria-live': 'polite' });
  const reset = h('button', { class: 'link', type: 'button', 'data-fid': 'filter-reset', onclick: () => onAction({ type: 'filter', filter: null }) });
  const empty = h('p', { class: 'hint tours-empty' });
  const groups = h('div', { class: 'tour-groups' });
  // What the marks in a row mean: the kind of tour in front of the name, the difficulty behind the figures.
  const key = h('p', { class: 'tours-key' });

  const el = h('div', { class: 'tours' },
    h('div', { class: 'tours-filter' },
      h('label', { class: 'search' }, icon('search'), search),
      h('div', { class: 'filter-grid' }, region.el, kind.el, difficulty.el, ascent),
      h('div', { class: 'tours-meta' }, count, reset),
      key),
    h('div', { class: 'tours-scroll' }, empty, groups));

  const pipsMark = (level) => {
    const pips = h('span', { class: 'pips', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
    pips.dataset.level = String(level);
    return pips;
  };

  function fillSelect(control, options, value) {
    if (changed(control, 'options', options)) {
      control.replaceChildren(...options.map((o) => h('option', { value: o.value, text: o.label })));
    }
    if (control.value !== value) control.value = value;
  }

  /** Never overwrite what the user is typing: a focused field keeps its text. */
  function fillInput(input, value) {
    if (document.activeElement !== input && input.value !== value) input.value = value;
  }

  const hover = (id) => onAction({ type: 'tour-hover', id });

  function createRow(tour) {
    const name = h('span', { class: 'tour-name' });
    const kindMark = h('span', { class: 'tour-kind' });
    const ascentCell = h('span', { class: 'tour-num' });
    const lengthCell = h('span', { class: 'tour-num' });
    const topCell = h('span', { class: 'tour-num' });
    const pips = h('span', { class: 'pips', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
    const button = h('button', {
      class: 'tour-row', type: 'button', 'data-fid': `tour-${tour.id}`,
      onclick: () => {
        hover(null); // the row disappears behind the card and would never report the pointer leaving
        onAction({ type: 'tour', id: tour.id });
      },
      onpointerenter: () => hover(tour.id),
      onpointerleave: () => hover(null),
      onfocus: () => hover(tour.id),
      onblur: () => hover(null),
    }, kindMark, name, ascentCell, lengthCell, topCell, pips);
    const li = h('li', { class: 'tour' }, button);
    li.refs = { button, name, kindMark, ascentCell, lengthCell, topCell, pips };
    return li;
  }

  function updateRow(li, tour) {
    if (!changed(li, 'tour', tour)) return;
    const { button, name, kindMark, ascentCell, lengthCell, topCell, pips } = li.refs;
    setText(name, tour.name);
    setAttr(button, 'aria-label', tour.label);
    setAttr(button, 'aria-current', tour.selected ? 'true' : null);
    setAttr(button, 'title', `${tour.kindLabel} · ${T.filterDifficulty}: ${tour.difficultyLabel}${tour.topName ? ` · ${tour.topName}` : ''}`);
    kindMark.replaceChildren(icon(tour.kind ?? 'gipfel', 14));
    ascentCell.replaceChildren(figure(tour.ascent));
    lengthCell.replaceChildren(figure(tour.length));
    topCell.replaceChildren(figure(tour.top));
    pips.dataset.level = { leicht: '1', mittel: '2', schwer: '3' }[tour.difficulty] ?? '0';
  }

  function createGroup() {
    const title = h('h3', { class: 'group-title' });
    const tile = dangerTile([], { small: true });
    const meta = h('span', { class: 'group-count' });
    const rows = h('ul', { class: 'tour-rows' });
    const section = h('section', { class: 'tour-group' }, h('div', { class: 'group-head' }, tile, title, meta), rows);
    section.refs = { title, tile, meta, rows };
    return section;
  }

  function updateGroup(section, group) {
    const { title, tile, meta, rows } = section.refs;
    if (changed(section, 'head', [group.name, group.countText, group.marks])) {
      setText(title, group.name);
      setText(meta, group.countText);
      fillTile(tile, group.marks);
      show(tile, group.marks.length > 0);
    }
    keyed(rows, group.tours, (tour) => tour.id, createRow, updateRow);
  }

  return {
    el,
    update(vm) {
      if (!changed(el, 'vm', vm)) return;
      filter = vm.filter;
      fillInput(search, vm.filter.q);
      fillSelect(region.control, vm.options.regions, vm.filter.region);
      fillSelect(kind.control, vm.options.kinds, vm.filter.kind);
      fillSelect(difficulty.control, vm.options.difficulties, vm.filter.difficulty);
      for (const input of [ascentMin, ascentMax]) {
        setAttr(input, 'min', vm.options.ascent.min);
        setAttr(input, 'max', vm.options.ascent.max);
        setAttr(input, 'step', vm.options.ascent.step);
      }
      fillInput(ascentMin, vm.filter.ascentMin === null ? '' : String(vm.filter.ascentMin));
      fillInput(ascentMax, vm.filter.ascentMax === null ? '' : String(vm.filter.ascentMax));
      setText(count, vm.countText);
      setText(reset, vm.resetLabel);
      show(reset, vm.activeFilters > 0);
      setText(empty, vm.emptyText ?? '');
      show(empty, !!vm.emptyText);
      if (changed(key, 'key', [vm.options.kinds, vm.options.difficulties])) {
        key.replaceChildren(
          ...vm.options.kinds.filter((o) => o.value).map((o) => h('span', { class: 'tours-key-item' }, icon(o.value, 12), o.label)),
          ...vm.options.difficulties.filter((o) => ['leicht', 'mittel', 'schwer'].includes(o.value))
            .map((o, i) => h('span', { class: 'tours-key-item' }, pipsMark(i + 1), o.label)));
      }
      show(key, vm.groups.length > 0);
      keyed(groups, vm.groups, (group) => group.regionId, createGroup, updateGroup);
    },
  };
}
