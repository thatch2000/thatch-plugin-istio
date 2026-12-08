// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// The pieces the plugin's views are drawn with: h() makes DOM elements
// (no framework), mount() draws a view and redraws it, and small parts
// (chips, dots, tables with a filter, segmented controls) in Thatch's
// look, on the theme's variables (styles.js).

import { CSS } from './styles.js';

// h('div.a.b', { attrs, on: { click }, style }, ...children)
export function h(tag, props, ...kids) {
  const [name, ...cls] = String(tag).split('.');
  const svg = SVG_TAGS.has(name);
  const el = svg ? document.createElementNS('http://www.w3.org/2000/svg', name) : document.createElement(name || 'div');
  if (cls.length) el.setAttribute('class', cls.join(' '));
  let children = kids;
  if (props == null || typeof props !== 'object' || props instanceof Node || Array.isArray(props)) children = [props, ...kids];
  else {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
      else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) { if (sv != null) el.style.setProperty(sk.startsWith('--') ? sk : sk.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), String(sv)); }
      else if (k === 'class') el.setAttribute('class', [el.getAttribute('class'), v].filter(Boolean).join(' '));
      else if (k === 'text') el.textContent = v;
      else if (k === 'value' && !svg) el.value = v;
      else if (k === 'checked' && !svg) el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}
const SVG_TAGS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'line', 'text', 'tspan', 'defs', 'marker', 'title', 'polyline', 'polygon', 'linearGradient', 'stop', 'clipPath']);
function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false || k === '') continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

let styled = false;
export function useStyles() {
  if (styled) return;
  styled = true;
  const s = document.createElement('style');
  s.textContent = CSS;
  document.head.append(s);
}

// mount draws a view with draw(state) into root and redraws on update;
// it keeps the scroll position and the focused input across redraws.
export function mount(root, draw) {
  useStyles();
  const box = h('div.i');
  root.append(box);
  const redraw = () => {
    const f = document.activeElement;
    const fid = f && f.dataset && f.dataset.keep;
    const sel = fid && typeof f.selectionStart === 'number' ? [f.selectionStart, f.selectionEnd] : null;
    const next = draw();
    box.replaceChildren(...(Array.isArray(next) ? next : [next]).flat(Infinity).filter(Boolean));
    if (fid) {
      const g = box.querySelector(`[data-keep="${fid}"]`);
      if (g) { g.focus(); if (sel && g.setSelectionRange) g.setSelectionRange(...sel); }
    }
  };
  return { redraw, box };
}

// ------------------------------------------------------------ parts --

export const TONE = { good: 'good', ok: 'good', warn: 'warn', warning: 'warn', bad: 'bad', error: 'bad', wait: 'wait', off: 'off', info: 'info', sleep: 'sleep' };
export const dot = (tone, title) => h('span.i-dot', { class: TONE[tone] || 'off', title });
export const chip = (text, tone = '', title) => h('span.i-chip', { class: TONE[tone] || tone, title }, text);
export const mono = (text, title) => h('span.i-mono', { title }, text);
export const muted = (...kids) => h('span.i-muted', ...kids);
export const empty = (title, text, ...extra) => h('div.i-empty', h('div.i-empty-title', title), text ? h('div.i-empty-text', text) : null, ...extra);
export const section = (title, right, ...kids) => h('section.i-section', h('div.i-section-head', h('h3', title), right ? h('div.i-section-right', right) : null), ...kids);
export const card = (cls, ...kids) => h(`div.i-card${cls ? `.${cls}` : ''}`, ...kids);
export const kv = (rows) => h('dl.i-kv', rows.filter(Boolean).flatMap(([k, v]) => [h('dt', k), h('dd', v == null || v === '' ? muted('—') : v)]));
export const button = (label, onClick, { kind = '', icon = '', title, disabled } = {}) => h('button.i-btn', { class: kind, on: { click: onClick }, title, disabled }, icon ? icon : null, label);

// link: a name that opens an object's page (navigate through the window).
export function link(api, r, label, { tab } = {}) {
  return h('a.i-link', { href: '#', title: `${r.kind} ${r.namespace ? `${r.namespace}/` : ''}${r.name}`, on: { click: (e) => { e.preventDefault(); e.stopPropagation(); api.navigate({ ...r, ...(tab ? { tab } : {}) }).catch(() => {}); } } }, label ?? r.name);
}

// go: a route of the window (a perspective's page or flow).
export const PERSP = '#/p/maltej.istio.istio';
export const go = (api, sub) => api.navigate(`${PERSP}/${sub}`).catch(() => {});
export const routeLink = (api, sub, label, cls = 'i-link') => h(`a.${cls}`, { href: '#', on: { click: (e) => { e.preventDefault(); go(api, sub); } } }, label);

// segmented: a small control of choices.
export function segmented(choices, value, onChange, { label } = {}) {
  return h('div.i-seg', { role: 'tablist', 'aria-label': label }, choices.map(([v, l, n]) => h('button', { class: v === value ? 'on' : '', role: 'tab', 'aria-selected': v === value ? 'true' : 'false', on: { click: () => onChange(v) } }, l, n != null ? h('span.i-seg-n', String(n)) : null)));
}

// search: a filter field.
export function search(value, onInput, placeholder = 'Filter…', key = 'filter') {
  return h('label.i-search', svgIcon('search', 13), h('input', { value, placeholder, 'data-keep': key, spellcheck: 'false', on: { input: (e) => onInput(e.target.value) } }));
}

// table: rows of objects with columns { name, get(row) → node, cls, width }.
export function table(cols, rows, { onRow, empty: none = 'Nothing.', dense = false, rowClass } = {}) {
  if (!rows.length) return h('div.i-table-empty', none);
  return h('div.i-table-wrap', h('table.i-table', { class: dense ? 'dense' : '' },
    h('thead', h('tr', cols.map((c) => h('th', { class: c.cls || '', style: c.width ? { width: c.width } : null }, c.name)))),
    h('tbody', rows.map((r) => h('tr', { class: [onRow ? 'click' : '', rowClass ? rowClass(r) : ''].filter(Boolean).join(' '), on: onRow ? { click: () => onRow(r) } : null }, cols.map((c) => h('td', { class: c.cls || '' }, c.get(r))))))));
}

// bar: a thin meter.
export const bar = (share, tone = '') => h('div.i-bar', { class: tone }, h('i', { style: { width: `${Math.max(0, Math.min(100, share * 100))}%` } }));

// stat: a number with its label.
export const stat = (label, value, sub, tone = '') => h('div.i-stat', { class: tone }, h('div.i-stat-label', label), h('div.i-stat-value', value), sub ? h('div.i-stat-sub', sub) : null);

// ------------------------------------------------------------ icons --

const PATHS = {
  search: 'M11 11l3.5 3.5M7 12.5A5.5 5.5 0 1 0 7 1.5a5.5 5.5 0 0 0 0 11z',
  arrow: 'M3 8h10M9 4l4 4-4 4',
  lock: 'M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3.5 7h9v7h-9z',
  unlock: 'M4.5 7V5a3.5 3.5 0 0 1 6.8-1.2M3.5 7h9v7h-9z',
  alert: 'M8 1.8l6.5 11.7H1.5zM8 6v3.5M8 11.6v.1',
  check: 'M3 8.5l3 3 7-7',
  x: 'M4 4l8 8M12 4l-8 8',
  info: 'M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM8 7.2v4M8 4.8v.1',
  play: 'M5 3l8 5-8 5z',
  refresh: 'M13.5 8A5.5 5.5 0 1 1 11.9 4M12 1.5V4.5H9',
  route: 'M3 13V9a3 3 0 0 1 3-3h7M10 3l3 3-3 3',
  shield: 'M8 1.5l5.5 2v4.2c0 3.2-2.3 5.6-5.5 6.8-3.2-1.2-5.5-3.6-5.5-6.8V3.5z',
  box: 'M8 1.5l6 3v7l-6 3-6-3v-7zM2 4.5l6 3 6-3M8 7.5v7',
  layers: 'M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3',
  pulse: 'M1.5 8h3l2-5 3 10 2-5h3',
  ext: 'M9 2.5h4.5V7M13.5 2.5L7 9M11.5 9.5v4h-9v-9h4',
  chevron: 'M6 4l4 4-4 4',
  dot: 'M8 8h.01',
};
export function svgIcon(name, size = 14, cls = '') {
  return h('svg', { class: `i-ico ${cls}`, width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, h('path', { d: PATHS[name] || PATHS.dot }));
}

// ------------------------------------------------------------ words --

export const SEVERITY = { error: 'Error', warning: 'Warning', info: 'Info' };
export const MODE_TONE = { STRICT: 'good', PERMISSIVE: 'warn', DISABLE: 'bad', UNSET: 'off' };
export const MODE_WORDS = { STRICT: 'mTLS only', PERMISSIVE: 'mTLS and plain text', DISABLE: 'plain text', UNSET: 'inherited' };

export function duration(s) {
  if (s == null || !Number.isFinite(s)) return '';
  if (s < 90) return `${Math.round(s)}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  if (s < 172800) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

// liveRefusal says, for the person, why live statistics could not be
// read.
export function liveRefusal(err, status) {
  if (/not a resource's path|proxy paths are not allowed/.test(err || '')) {
    return 'This Thatch does not pass requests below a pod’s proxy subresource (…/pods/<pod>:15090/proxy/stats/prometheus) to plugins yet.';
  }
  if (status === 403) return `Not allowed: ${err}. Reading a proxy’s statistics needs “get pods/proxy” in the pod’s namespace.`;
  if (status === 503 || status === 502) return `The proxies could not be reached through the API server: ${err}`;
  return err || 'The proxies’ statistics could not be read.';
}
