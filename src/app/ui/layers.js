// Panel "Ebenen": one switch per map layer and the legend of what is switched on. The panel can
// be folded to its title to leave the column to the bulletin.

import { h, setText, setAttr, show, changed, keyed, replaceKeeping, nextId } from './dom.js';
import { icon } from './icons.js';
import { inkOn } from './charts.js';
import { S } from '../strings.de.js';

export function createLayersPanel({ onAction, folded = false }) {
  const headingId = nextId('ebenen');
  const bodyId = nextId('ebenen-body');
  const heading = h('h2', { class: 'panel-title', id: headingId });
  const switches = h('ul', { class: 'layers' });
  const legends = h('div', { class: 'legends' });
  const body = h('div', { class: 'panel-body', id: bodyId }, switches, legends);
  const fold = h('button', { class: 'icon-btn fold', type: 'button', 'data-fid': 'ebenen-fold', 'aria-controls': bodyId, onclick: () => setFolded(!isFolded) }, icon('chevronDown', 14));
  const el = h('section', { class: 'panel glass panel-ebenen', 'data-panel': 'ebenen', 'aria-labelledby': headingId },
    h('div', { class: 'panel-head' }, heading, fold), body);

  let isFolded = folded;
  function setFolded(value) {
    isFolded = value;
    el.classList.toggle('is-folded', isFolded);
    show(body, !isFolded);
    setAttr(fold, 'aria-expanded', isFolded ? 'false' : 'true');
    const label = isFolded ? S.sheet.expand(S.layers.title) : S.sheet.collapse(S.layers.title);
    setAttr(fold, 'aria-label', label);
    setAttr(fold, 'title', label);
  }
  setFolded(isFolded);

  function createSwitch(layer) {
    const reasonId = nextId('layer-reason');
    const input = h('input', {
      type: 'checkbox', role: 'switch', 'data-fid': `layer-${layer.name}`,
      onchange: () => onAction({ type: 'layer', name: layer.name, on: input.checked }),
    });
    const label = h('span', { class: 'switch-label' });
    const reason = h('span', { class: 'switch-reason', id: reasonId });
    const li = h('li', { class: 'layer' }, h('label', { class: 'switch' }, input, h('span', { class: 'switch-track', 'aria-hidden': 'true' }), h('span', { class: 'switch-text' }, label, reason)));
    li.refs = { input, label, reason, reasonId };
    return li;
  }

  function updateSwitch(li, layer) {
    if (!changed(li, 'layer', layer)) return;
    const { input, label, reason, reasonId } = li.refs;
    setText(label, layer.label);
    if (input.checked !== layer.on) input.checked = layer.on;
    if (input.disabled !== layer.disabled) input.disabled = layer.disabled;
    setText(reason, layer.reason ?? '');
    show(reason, !!layer.reason);
    setAttr(input, 'aria-describedby', layer.reason ? reasonId : null);
    li.classList.toggle('is-disabled', layer.disabled);
    li.dataset.layer = layer.name;
  }

  function legendBlock(legend) {
    const title = h('h3', { class: 'legend-title', text: legend.title });
    const note = legend.note ? h('p', { class: 'hint', text: legend.note }) : null;
    if (legend.kind === 'hatch') {
      return h('div', { class: 'legend legend-hatch' }, h('div', { class: 'legend-row' }, h('span', { class: 'hatch', 'aria-hidden': 'true' }), title), note);
    }
    const entries = h('ul', { class: `legend-entries legend-${legend.kind}` }, legend.entries.map((entry) => {
      const swatch = h('span', { class: 'swatch', 'aria-hidden': 'true' });
      swatch.style.background = entry.color;
      if (entry.rating) swatch.style.color = inkOn(entry.rating);
      return h('li', null, swatch, h('span', { class: 'legend-label', text: entry.label }));
    }));
    return h('div', { class: `legend legend-${legend.id}` }, title, entries, note);
  }

  return {
    el,
    update(vm) {
      if (!changed(el, 'vm', vm)) return;
      setText(heading, vm.title);
      keyed(switches, vm.items, (layer) => layer.name, createSwitch, updateSwitch);
      if (changed(legends, 'legends', vm.legends)) replaceKeeping(legends, vm.legends.map(legendBlock));
      show(legends, vm.legends.length > 0);
    },
  };
}
