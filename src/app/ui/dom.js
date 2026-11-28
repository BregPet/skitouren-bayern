// Small DOM helpers for the interface. Text only ever enters the page through textContent or
// attributes set here, never through innerHTML: bulletin texts and tour names are data.

import { NBSP } from '../strings.de.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Names that are set as element properties; everything else becomes an attribute.
const PROPS = new Set([
  'hidden', 'disabled', 'checked', 'value', 'type', 'id', 'title', 'href', 'target', 'rel', 'placeholder', 'name',
  'htmlFor', 'tabIndex', 'open', 'min', 'max', 'step', 'inputMode', 'autocomplete', 'spellcheck', 'selected',
]);

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** Create an HTML element: h('button', { class: 'btn', onclick: fn, 'aria-label': 'x' }, 'Text', child). */
export function h(tag, props = null, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (PROPS.has(key)) el[key] = value;
    else if (value !== false) el.setAttribute(key, value === true ? '' : value);
  }
  append(el, children);
  return el;
}

/** Create an SVG element; every prop is an attribute. */
export function s(tag, props = null, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'text') el.textContent = value;
    else el.setAttribute(key, value);
  }
  append(el, children);
  return el;
}

/** Set text only if it differs, so an unchanged node is never touched. */
export function setText(el, value) {
  const text = value ?? '';
  if (el.textContent !== text) el.textContent = text;
}

/** Set or remove (null, undefined, false) an attribute, only if it differs. */
export function setAttr(el, name, value) {
  if (value === null || value === undefined || value === false) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else {
    const text = value === true ? '' : String(value);
    if (el.getAttribute(name) !== text) el.setAttribute(name, text);
  }
}

export function show(el, visible) {
  if (el.hidden === visible) el.hidden = !visible;
}

/**
 * True if `value` differs from what was last recorded for this element and slot. Components use it
 * to skip work: update(vm) runs on every pointer move, most parts of the view model stay the same.
 */
export function changed(el, slot, value) {
  const key = typeof value === 'string' ? value : JSON.stringify(value) ?? 'undefined';
  const memo = (el.__memo ??= {});
  if (memo[slot] === key) return false;
  memo[slot] = key;
  return true;
}

/**
 * Replace the children of `el`, keeping keyboard focus: an element that had focus is found again
 * by its data-fid and focused without scrolling.
 */
export function replaceKeeping(el, ...nodes) {
  const active = document.activeElement;
  const fid = active && active !== el && el.contains(active) ? active.dataset?.fid : null;
  el.replaceChildren(...nodes.flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false));
  if (fid) {
    for (const candidate of el.querySelectorAll('[data-fid]')) {
      if (candidate.dataset.fid === fid) {
        candidate.focus({ preventScroll: true });
        break;
      }
    }
  }
}

/**
 * Reconcile the children of `parent` with `items` by key. Existing elements are kept (and with them
 * focus, hover and scroll state), moved if the order changed, and removed if their item is gone.
 * @param {Element} parent
 * @param {any[]} items
 * @param {(item:any) => string} keyOf
 * @param {(item:any) => Element} create builds a new element (called once per key)
 * @param {(el:Element, item:any) => void} update patches an element
 */
export function keyed(parent, items, keyOf, create, update) {
  const existing = new Map();
  for (const child of parent.children) existing.set(child.dataset.key, child);
  let previous = null;
  for (const item of items) {
    const key = String(keyOf(item));
    let el = existing.get(key);
    if (el) existing.delete(key);
    else {
      el = create(item);
      el.dataset.key = key;
    }
    update(el, item);
    const expected = previous ? previous.nextElementSibling : parent.firstElementChild;
    if (expected !== el) parent.insertBefore(el, expected);
    previous = el;
  }
  for (const el of existing.values()) el.remove();
}

/** "791 Hm" -> number and unit in separate spans, so the unit can be set smaller. */
export function figure(text, cls = 'fig') {
  const value = text ?? '';
  const at = value.lastIndexOf(NBSP);
  if (at <= 0 || at === value.length - 1) return h('span', { class: cls }, h('span', { class: 'fig-n', text: value }));
  return h('span', { class: cls }, h('span', { class: 'fig-n', text: value.slice(0, at) }), h('span', { class: 'fig-u', text: `${NBSP}${value.slice(at + 1)}` }));
}

let uid = 0;
/** A document-unique id for label/control pairs. */
export const nextId = (prefix) => `${prefix}-${++uid}`;

export const prefersReducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
