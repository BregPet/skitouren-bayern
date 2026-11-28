// Panel "Lawinenlage": bulletin status, morning/afternoon switch, the ten regions, and the opened
// region with its bands, problems and the bulletin's own text.

import { h, setText, setAttr, show, changed, keyed, replaceKeeping, nextId, prefersReducedMotion } from './dom.js';
import { icon } from './icons.js';
import { dangerTile, fillTile, dangerChip, aspectRose } from './charts.js';

export function createBulletinPanel({ onAction }) {
  const headingId = nextId('lawine');
  const noteId = nextId('period-note');
  const heading = h('h2', { class: 'panel-title', id: headingId });
  const badge = h('span', { class: 'badge' });
  const statusLine = h('p', { class: 'status-line' });
  const published = h('p', { class: 'status-sub' });
  const note = h('p', { class: 'status-note' });
  const status = h('div', { class: 'status' }, statusLine, published, note);

  // Morning / afternoon: two radios in a segmented control.
  const radioName = nextId('period');
  const radios = ['am', 'pm'].map((value) => {
    const input = h('input', { type: 'radio', name: radioName, value, 'data-fid': `period-${value}`, onchange: () => input.checked && onAction({ type: 'period', period: value }) });
    const label = h('span', { class: 'seg-label' });
    return { value, input, label, el: h('label', { class: 'seg-item' }, input, label) };
  });
  const seg = h('div', { class: 'seg', role: 'radiogroup' }, radios.map((r) => r.el));
  const segNote = h('p', { class: 'hint', id: noteId });

  const regions = h('ul', { class: 'regions' });
  const body = h('div', { class: 'panel-body' }, status, h('div', { class: 'period' }, seg, segNote), regions);
  const el = h('section', { class: 'panel glass panel-lawine', 'data-panel': 'lawine', 'aria-labelledby': headingId },
    h('div', { class: 'panel-head' }, heading, badge), body);

  let openId = null;

  function createRegion(region) {
    const tile = dangerTile([]);
    const name = h('span', { class: 'region-name' });
    const text = h('span', { class: 'region-text' });
    const detailId = nextId('region');
    const button = h('button', {
      class: 'region-row', type: 'button', 'data-fid': `region-${region.id}`, 'aria-controls': detailId,
      onclick: () => onAction({ type: 'region', id: button.getAttribute('aria-expanded') === 'true' ? null : region.id }),
    }, tile, h('span', { class: 'region-main' }, name, text), icon('chevronDown'));
    const detail = h('div', { class: 'region-detail', id: detailId, hidden: true });
    const li = h('li', { class: 'region' }, button, detail);
    li.refs = { tile, name, text, button, detail };
    return li;
  }

  function updateRegion(li, region) {
    if (!changed(li, 'row', region)) return;
    const { tile, name, text, button } = li.refs;
    fillTile(tile, region.marks);
    setText(name, region.name);
    setText(text, region.text);
    show(text, region.text !== '');
    setAttr(button, 'aria-expanded', region.selected ? 'true' : 'false');
    li.classList.toggle('is-selected', region.selected);
  }

  function problemBlock(p) {
    return h('li', { class: `problem${p.hazard ? '' : ' problem-calm'}` },
      aspectRose({ problem: p.aspects }, p.roseLabel, 46),
      h('div', { class: 'problem-main' },
        h('p', { class: 'problem-name' }, p.name, p.when ? h('span', { class: 'tag', text: p.when }) : null),
        h('p', { class: 'problem-facts' }, h('span', { text: p.aspectsText }), h('span', { text: p.range }))));
  }

  function detailNodes(d) {
    if (!d.hasBulletin) {
      return [h('p', { class: 'hint', text: d.noDataText }), d.weather ? weatherBlock(d.weather) : null];
    }
    return [
      h('h3', { class: 'sub', text: d.bandsHeading }),
      h('ul', { class: 'bands' }, d.bands.map((band) => h('li', { class: 'band' },
        dangerChip(band),
        h('span', { class: 'band-level', text: band.level }),
        h('span', { class: 'band-range', text: band.range })))),
      d.treelineNote ? h('p', { class: 'hint', text: d.treelineNote }) : null,
      h('h3', { class: 'sub', text: d.problemsHeading }),
      d.problems.length ? h('ul', { class: 'problems' }, d.problems.map(problemBlock)) : h('p', { class: 'hint', text: d.noProblemsText }),
      d.lead || d.texts.length ? h('h3', { class: 'sub', text: d.textHeading }) : null,
      // The bulletin's own wording: textContent only, line breaks kept by white-space: pre-line.
      d.lead ? h('p', { class: 'quote quote-lead', text: d.lead }) : null,
      d.texts.map((t) => [h('h4', { class: 'quote-title', text: t.title }), h('p', { class: 'quote', text: t.text })]),
      d.weather ? weatherBlock(d.weather) : null,
    ];
  }

  function weatherBlock(w) {
    return [
      h('h3', { class: 'sub', text: w.title }),
      h('dl', { class: 'kv' }, w.rows.map((row) => [h('dt', { text: row.label }), h('dd', { class: 'num', text: row.value })])),
      h('p', { class: 'hint', text: w.source }),
    ];
  }

  return {
    el,
    update(vm) {
      if (!changed(el, 'vm', vm)) return;
      setText(heading, vm.title);
      setText(badge, vm.badge);
      badge.dataset.tone = vm.tone;
      status.dataset.tone = vm.tone;
      setText(statusLine, vm.statusText);
      setText(published, vm.publishedText ?? '');
      show(published, !!vm.publishedText);
      setText(note, vm.note ?? '');
      show(note, !!vm.note);

      setAttr(seg, 'aria-label', vm.period.label);
      setAttr(seg, 'aria-describedby', vm.period.note ? noteId : null);
      seg.classList.toggle('is-disabled', vm.period.disabled);
      for (const radio of radios) {
        const option = vm.period.options.find((o) => o.value === radio.value);
        setText(radio.label, option.label);
        if (radio.input.checked !== option.selected) radio.input.checked = option.selected;
        if (radio.input.disabled !== vm.period.disabled) radio.input.disabled = vm.period.disabled;
      }
      setText(segNote, vm.period.note ?? '');
      show(segNote, !!vm.period.note);

      setAttr(regions, 'aria-label', vm.regionsLabel);
      keyed(regions, vm.regions, (r) => r.id, createRegion, updateRegion);

      const opened = vm.detail?.id ?? null;
      for (const li of regions.children) {
        const { detail } = li.refs;
        const isOpen = li.dataset.key === opened;
        show(detail, isOpen);
        if (isOpen) {
          if (changed(detail, 'detail', vm.detail)) replaceKeeping(detail, detailNodes(vm.detail));
        } else if (detail.childElementCount) {
          detail.replaceChildren();
          changed(detail, 'detail', null);
        }
      }
      // A newly opened region is brought into view once; nothing scrolls on later updates.
      if (opened && opened !== openId) {
        const li = [...regions.children].find((item) => item.dataset.key === opened);
        li?.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      }
      openId = opened;
    },
  };
}
