// The interface over the 3D model. createUi builds it once; update(vm) patches it.
//
//   const ui = createUi(document.getElementById('ui'), { onAction });
//   ui.update(buildViewModel(state, data));      // as often as needed: unchanged parts are not touched
//   ui.toast('Text');
//   ui.insets() -> { left, right, top, bottom }  // CSS pixels the panels cover; also sent to onInsets
//
// From 900 px two columns float left and right of the model. Below that the panels share one bottom
// sheet with tabs. Local view state (open tab, sheet, collapsed columns, scroll) lives here; everything
// else comes from the view model, and every user intent leaves through onAction.

import { h, setText, setAttr, show, changed, nextId } from './dom.js';
import { icon } from './icons.js';
import { createHeader } from './header.js';
import { createBulletinPanel } from './bulletin.js';
import { createLayersPanel } from './layers.js';
import { createTourList } from './tours.js';
import { createTourCard } from './card.js';
import { createStationPanel } from './station.js';
import { createReadout, createFooter } from './readout.js';
import { S } from '../strings.de.js';

/** Below this width the panels become a bottom sheet (keep in step with app.css). */
export const SHEET_BREAKPOINT = 900;
const TABS = ['lawine', 'ebenen', 'touren', 'quellen'];

/**
 * @param {HTMLElement} root the #ui element
 * @param {object} [opts]
 * @param {(action:object) => void} [opts.onAction] see CONTRACT.md for the action list
 * @param {(insets:{left:number,right:number,top:number,bottom:number}) => void} [opts.onInsets]
 *   called when the area covered by panels changes, so the camera can keep the model clear of them
 * @param {{sheet?:'open'|'peek', tab?:string, collapsed?:{left?:boolean,right?:boolean}}} [opts.initial]
 * @returns {{update:(vm:object) => void, toast:(text:string, ms?:number) => void, insets:() => object, destroy:() => void}}
 */
export function createUi(root, { onAction = () => {}, onInsets = null, initial = {} } = {}) {
  const act = (action) => onAction(action);
  root.classList.add('ui');

  const header = createHeader({ onAction: act });
  const lawine = createBulletinPanel({ onAction: act });
  const ebenen = createLayersPanel({ onAction: act });
  const station = createStationPanel({ onAction: act });
  const tourList = createTourList({ onAction: act });
  const card = createTourCard({ onAction: act });
  const readout = createReadout();
  const footer = createFooter();

  // Touren: the list, or the card of the selected tour in its place.
  const tourenId = nextId('touren');
  const tourenTitle = h('h2', { class: 'panel-title', id: tourenId });
  const listView = h('div', { class: 'view view-list' }, h('div', { class: 'panel-head' }, tourenTitle), tourList.el);
  const cardView = h('div', { class: 'view view-card', hidden: true }, card.el);
  const touren = h('section', { class: 'panel glass panel-touren', 'data-panel': 'touren', 'aria-labelledby': tourenId }, listView, cardView);

  // Sources as a panel of their own on small screens.
  const quellenId = nextId('quellen');
  const quellenTitle = h('h2', { class: 'panel-title', id: quellenId });
  const quellenBody = h('div', { class: 'panel-body' });
  const quellen = h('section', { class: 'panel glass panel-quellen', 'data-panel': 'quellen', 'aria-labelledby': quellenId }, h('div', { class: 'panel-head' }, quellenTitle), quellenBody);
  const tabPanels = { lawine: lawine.el, ebenen: ebenen.el, touren, quellen };

  // Wide layout: two columns, each can be folded away to free the view.
  const column = (side, label) => {
    const inner = h('div', { class: 'col-inner' });
    const toggle = h('button', { class: 'col-toggle', type: 'button', 'data-fid': `col-${side}`, onclick: () => setCollapsed(side, !collapsed[side]) }, icon('chevron', 12));
    const el = h('div', { class: `col col-${side}` }, toggle, inner);
    return { el, inner, toggle, label };
  };
  const cols = { left: column('left', S.sheet.panelLeft), right: column('right', S.sheet.panelRight) };
  const collapsed = { left: !!initial.collapsed?.left, right: !!initial.collapsed?.right };
  const mid = h('div', { class: 'mid' });

  // Narrow layout: one sheet with tabs.
  const handle = h('button', { class: 'sheet-handle', type: 'button', 'data-fid': 'sheet-handle', onclick: () => setSheet(sheetState === 'open' ? 'peek' : 'open') }, h('span', { 'aria-hidden': 'true' }));
  const tabButtons = TABS.map((id) => h('button', {
    class: 'tab', type: 'button', role: 'tab', id: nextId(`tab-${id}`), 'data-tab': id, 'data-fid': `tab-${id}`, text: S.sheet.tabs[id],
    onclick: () => {
      setTab(id);
      setSheet('open');
    },
    onkeydown: (event) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const next = TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length];
      setTab(next);
      tabButtons[TABS.indexOf(next)].focus();
    },
  }));
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': S.sheet.tabsLabel }, tabButtons);
  const sheetNote = h('div', { class: 'sheet-note' });
  const sheetChrome = h('div', { class: 'sheet-chrome' }, handle, tabs, sheetNote);
  const sheetBody = h('div', { class: 'sheet-body' });
  const sheet = h('div', { class: 'sheet glass' }, sheetChrome, sheetBody);

  const toastText = h('span');
  const toastEl = h('div', { class: 'toast glass', role: 'status', 'aria-live': 'polite', hidden: true }, toastText,
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': S.app.toastClose, onclick: () => hideToast() }, icon('close', 12)));

  root.append(cols.left.el, cols.right.el, mid, sheet, toastEl);

  let tab = TABS.includes(initial.tab) ? initial.tab : 'lawine';
  let sheetState = initial.sheet === 'open' ? 'open' : 'peek';
  let narrow = null;
  let cardId = null;
  let selected = null; // what was selected at the last update; null before the first one
  let lastInsets = '';
  let footerHeight = 0;

  // --- layout ---------------------------------------------------------------------------------------

  const query = matchMedia(`(max-width: ${SHEET_BREAKPOINT - 1}px)`);

  function applyTabs() {
    for (const [id, panel] of Object.entries(tabPanels)) {
      const active = !narrow || id === tab;
      show(panel, active);
      setAttr(panel, 'role', narrow ? 'tabpanel' : null);
    }
    tabButtons.forEach((button, i) => {
      const active = TABS[i] === tab;
      setAttr(button, 'aria-selected', active ? 'true' : 'false');
      button.tabIndex = active ? 0 : -1;
    });
  }

  function applySheet() {
    root.dataset.sheet = sheetState;
    setAttr(handle, 'aria-expanded', sheetState === 'open' ? 'true' : 'false');
    setAttr(handle, 'aria-label', sheetState === 'open' ? S.sheet.close : S.sheet.open);
    sheetBody.inert = narrow === true && sheetState !== 'open';
  }

  function applyCollapsed() {
    for (const side of ['left', 'right']) {
      const { el, inner, toggle, label } = cols[side];
      el.classList.toggle('is-collapsed', collapsed[side]);
      inner.inert = collapsed[side];
      setAttr(toggle, 'aria-expanded', collapsed[side] ? 'false' : 'true');
      const text = collapsed[side] ? S.sheet.expand(label) : S.sheet.collapse(label);
      setAttr(toggle, 'aria-label', text);
      setAttr(toggle, 'title', text);
    }
  }

  function layout() {
    const next = query.matches;
    if (next === narrow) return;
    narrow = next;
    root.dataset.layout = narrow ? 'sheet' : 'columns';
    if (narrow) {
      root.prepend(header.el);
      sheetBody.append(station.el, lawine.el, ebenen.el, touren, quellen);
      quellenBody.append(footer.sources);
      footer.sources.open = true;
      sheetNote.append(footer.note);
      mid.replaceChildren(readout.el);
    } else {
      cols.left.inner.append(header.el, lawine.el, ebenen.el);
      cols.right.inner.append(station.el, touren);
      footer.sources.open = false;
      footer.el.append(footer.note, footer.sources);
      mid.replaceChildren(readout.el, footer.el);
      quellen.remove();
    }
    applyTabs();
    applySheet();
    applyCollapsed();
    reportInsets();
  }

  function setTab(id) {
    if (!TABS.includes(id) || id === tab) return;
    tab = id;
    applyTabs();
    sheetBody.scrollTop = 0;
  }

  function setSheet(next) {
    if (next === sheetState) return;
    sheetState = next;
    applySheet();
    reportInsets();
  }

  function setCollapsed(side, value) {
    collapsed[side] = value;
    applyCollapsed();
    reportInsets();
  }

  // --- insets: what the panels cover ------------------------------------------------------------------

  function insets() {
    const width = root.clientWidth;
    if (narrow) {
      const top = header.el.offsetTop + header.el.offsetHeight;
      const bottom = sheetState === 'open' ? sheet.offsetHeight : sheetChrome.offsetHeight;
      return { left: 0, right: 0, top, bottom };
    }
    // Bottom: the footer with its list of sources closed. The hover readout and the opened list
    // come and go; the camera must not move with them.
    if (!footer.sources.open && footer.el.offsetHeight) footerHeight = footer.el.offsetHeight;
    const gutter = cols.left.el.offsetTop;
    return {
      left: collapsed.left ? 0 : cols.left.el.offsetLeft + cols.left.el.offsetWidth,
      right: collapsed.right ? 0 : width - cols.right.el.offsetLeft,
      top: 0,
      bottom: footerHeight ? footerHeight + gutter : 0,
    };
  }

  function reportInsets() {
    const value = insets();
    const peek = narrow ? sheetChrome.offsetHeight : 0;
    const key = JSON.stringify([value, peek]);
    if (key === lastInsets) return;
    lastInsets = key;
    for (const side of ['left', 'right', 'top', 'bottom']) root.style.setProperty(`--ui-inset-${side}`, `${value[side]}px`);
    if (narrow) root.style.setProperty('--sheet-peek', `${peek}px`); // how much of the closed sheet stays visible
    onInsets?.(value);
  }

  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => reportInsets()) : null;
  for (const el of [root, cols.left.el, cols.right.el, mid, sheetChrome, header.el]) resizeObserver?.observe(el);
  query.addEventListener('change', layout);

  // --- toast ----------------------------------------------------------------------------------------

  let toastTimer = 0;
  function hideToast() {
    clearTimeout(toastTimer);
    show(toastEl, false);
  }
  function toast(message, ms = 6000) {
    setText(toastText, message);
    show(toastEl, true);
    clearTimeout(toastTimer);
    if (ms > 0) toastTimer = setTimeout(hideToast, ms);
  }

  // --- update ---------------------------------------------------------------------------------------

  function update(vm) {
    header.update(vm.header);
    lawine.update(vm.bulletin);
    ebenen.update(vm.layers);
    setText(tourenTitle, vm.tours.title);
    tourList.update(vm.tours);
    card.update(vm.card);
    station.update(vm.station);
    readout.update(vm.readout);
    footer.update(vm.footer);
    setText(quellenTitle, vm.footer.sourcesTitle);

    // List and card share one place. Focus follows only if it sat in the part that just disappeared.
    const nextCard = vm.card?.id ?? null;
    if (changed(touren, 'view', nextCard !== null)) {
      const hadFocus = touren.contains(document.activeElement);
      show(listView, nextCard === null);
      show(cardView, nextCard !== null);
      if (hadFocus) {
        const target = nextCard !== null
          ? card.el.querySelector('.card-name')
          : [...listView.querySelectorAll('[data-fid]')].find((el) => el.dataset.fid === `tour-${cardId}`) ?? listView.querySelector('input');
        target?.focus({ preventScroll: true });
      }
    }
    // A new selection (a tour, a station or a region, also one made on the map) is brought on screen:
    // its tab opens on a small screen, a folded column unfolds. Later updates change nothing here.
    const selection = { tour: nextCard, station: vm.station?.id ?? null, region: vm.bulletin.detail?.id ?? null };
    if (selected) {
      const isNew = (key) => selection[key] !== null && selection[key] !== selected[key];
      if (isNew('tour')) reveal('touren', 'right', true);
      else if (isNew('station')) reveal(null, 'right', true);
      else if (isNew('region')) reveal('lawine', 'left', false);
    }
    selected = selection;
    cardId = nextCard;
  }

  /** Make the place of a new selection visible. `toTop` starts a small-screen sheet at its top. */
  function reveal(tabId, side, toTop) {
    if (narrow) {
      if (tabId) setTab(tabId);
      setSheet('open');
      if (toTop) sheetBody.scrollTop = 0;
    } else if (collapsed[side]) {
      setCollapsed(side, false);
    }
  }

  layout();

  return {
    update,
    toast,
    insets,
    destroy() {
      query.removeEventListener('change', layout);
      resizeObserver?.disconnect();
      clearTimeout(toastTimer);
      root.replaceChildren();
    },
  };
}
