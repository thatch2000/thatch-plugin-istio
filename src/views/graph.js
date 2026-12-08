// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// The traffic graph: the static topology from the configuration (a
// service to its workloads, with the routes' weights; who may call whom
// by AuthorizationPolicy), and live traffic from the proxies' own
// statistics, sampled twice through the API server's pod proxy, or from a
// Prometheus when there is one. Drawn as SVG in the theme's colours.

import { arr, nsOf, obj } from '../k8s.js';
import { podProxy } from '../mesh.js';
import { layout, pctWords, rateWords, topology } from '../graph.js';
import { prometheusOf, promEdges, sample } from '../stats.js';
import { card, chip, dot, empty, h, link, liveRefusal, muted, segmented, svgIcon } from '../ui.js';
import { view } from './common.js';

const LIVE_EVERY = 12000;

function podsToRead(snap, ns) {
  return arr(snap.pods).filter((p) => (!ns || nsOf(p) === ns) && podProxy(p).kind === 'sidecar' && obj(p.status).phase === 'Running');
}

export const graph = view({
  every: 45000,
  state: () => ({ live: true, allowed: true, source: 'proxies', sel: '', sample: null, sampling: false, at: 0 }),
  start(ctx) {
    const tick = async () => {
      const c = ctx.api && ctx;
      const st = c.state;
      if (!st.live || st.sampling || !st.snap) return;
      st.sampling = true;
      c.set({});
      try {
        if (st.source === 'prometheus' && st.prom) {
          const es = await promEdges(c.api, st.prom);
          st.sample = { at: Date.now(), seconds: 60, edges: es, read: 1, failed: 0, refused: '', source: `Prometheus ${st.prom.namespace}/${st.prom.name}` };
        } else {
          const r = await sample(c.api, podsToRead(st.snap, st.ns), { seconds: 5 });
          st.sample = { ...r, source: 'the proxies’ statistics' };
        }
      } catch (e) {
        st.sample = { refused: e.message, status: e.status || 0, edges: [] };
      }
      st.sampling = false;
      c.set({});
    };
    ctx.state.tick = tick;
    ctx.state.timer = setInterval(tick, LIVE_EVERY);
    setTimeout(tick, 1200);
  },
  stop(ctx) { clearInterval(ctx.state.timer); },
  draw({ data: snap, props, state, set, api }) {
    const ns = props.ns || '';
    state.snap = snap;
    state.ns = ns;
    state.prom = prometheusOf(snap.services);
    const live = state.live && state.sample && !state.sample.refused ? state.sample.edges : null;
    const g = topology(snap, { ns, live, showAllowed: state.allowed });
    if (!g.nodes.length) return card('', empty(ns ? `Nothing of ${ns} is in the mesh` : 'Nothing is in the mesh yet', 'The graph shows services whose pods have a proxy, with their routes and who may call them.'));
    const L = layout(g);
    const sel = L.nodes.find((n) => n.id === state.sel) || null;
    const svg = draw(L, sel, (id) => set({ sel: state.sel === id ? '' : id }));
    const s = state.sample;
    const status = !state.live ? muted('Live traffic is off: the configuration only.')
      : state.sampling && !s ? h('span.i-row.i-muted', dot('wait'), 'Sampling the proxies… (twice, 5 s apart)')
        : s && s.refused ? null
          : s ? h('span.i-row.i-muted', dot(state.sampling ? 'wait' : 'good'), `Live from ${s.source}: ${s.read} proxies read over ${Math.round(s.seconds)} s${s.failed ? `, ${s.failed} not` : ''} · ${new Date(s.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`) : null;
    const toolbar = h('div.i-spread',
      h('div.i-row',
        segmented([['on', 'Live'], ['off', 'Configuration']], state.live ? 'on' : 'off', (v) => { set({ live: v === 'on' }); if (v === 'on' && state.tick) state.tick(); }, { label: 'Traffic' }),
        state.prom ? segmented([['proxies', 'Proxies'], ['prometheus', 'Prometheus']], state.source, (v) => { set({ source: v, sample: null }); state.tick(); }, { label: 'Source' }) : null,
        h('label.i-row.i-small.i-muted', h('input', { type: 'checkbox', checked: state.allowed, on: { change: (e) => set({ allowed: e.target.checked }) } }), 'Who may call (AuthorizationPolicy)')),
      status);
    const legend = h('div.i-legend',
      h('span', h('i.backs'), 'routes to its pods (weight)'),
      state.allowed ? h('span', h('i.allowed'), 'may call, by policy') : null,
      h('span', h('i.live'), 'live requests/s · errors'),
      h('span.i-row', svgIcon('lock', 12), 'mTLS seen'),
      h('span.i-row', h('span', { style: { color: 'var(--warn)' } }, svgIcon('unlock', 12)), 'plain text seen'));
    const refusal = state.live && s && s.refused ? h('div.i-note.warn', svgIcon('alert', 14), h('span', h('b', 'No live traffic. '), liveRefusal(s.refused, s.status), ' The graph shows the configuration only.')) : null;
    return [toolbar, refusal, h('div.i-graph-wrap', { style: { height: `${Math.max(360, Math.min(760, L.height + 20))}px` } }, svg, sel ? side(api, sel, L, () => set({ sel: '' })) : null), legend];
  },
});

// draw makes the SVG of a laid out graph.
function draw(L, sel, pick) {
  const near = sel ? new Set(L.edges.filter((e) => e.from === sel.id || e.to === sel.id).flatMap((e) => [e.from, e.to])) : null;
  const marker = (id, cls) => h('marker', { id, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' }, h('path', { d: 'M1,1 L9,5 L1,9 z', class: cls }));
  const defs = h('defs', marker('m-backs', 'mk-backs'), marker('m-allowed', 'mk-allowed'), marker('m-live', 'mk-live'), marker('m-bad', 'mk-bad'), marker('m-warn', 'mk-warn'),
    h('style', `.mk-backs{fill:color-mix(in srgb, var(--accent) 45%, var(--border))}.mk-allowed{fill:var(--faint)}.mk-live{fill:var(--ok)}.mk-bad{fill:var(--danger)}.mk-warn{fill:var(--warn)}`));
  const labs = [];
  const edges = L.edges.slice().sort((a, b) => (a.live ? 1 : 0) - (b.live ? 1 : 0)).map((e) => {
    const errRate = e.rps ? (e.err || 0) / e.rps : 0;
    const tone = e.live ? (errRate >= 0.05 ? 'bad' : errRate > 0 ? 'warn' : '') : '';
    const kind = e.live ? 'live' : e.kind;
    const mk = e.live ? (tone ? `m-${tone}` : 'm-live') : e.kind === 'allowed' ? 'm-allowed' : 'm-backs';
    const dim = near && !(near.has(e.from) && near.has(e.to)) ? { opacity: '.18' } : null;
    const labels = [];
    const denied = e.codes ? (e.codes['403'] || 0) : 0;
    if (e.live && e.rps > 0) labels.push([`${rateWords(e.rps)}${e.err ? ` · ${pctWords(errRate)} err` : ''}${denied >= 0.01 ? ` · ${pctWords(denied / e.rps)} denied` : ''}`, tone || (denied / e.rps >= 0.05 ? 'warn' : '')]);
    else if (e.live) labels.push(['idle', 'muted']);
    else if (e.kind === 'backs' && e.weight != null) labels.push([`${e.weight}%`, e.weight ? '' : 'muted']);
    if (labels.length) labs.push(h('g', { class: `edge ${kind} ${tone}`, style: dim }, edgeLabel(e.mx, e.my, labels[0][0], labels[0][1], e.mtls ? 'lock' : e.plain ? 'unlock' : '')));
    return h('g', { class: `edge ${kind} ${tone}`, style: dim },
      h('path', { d: e.d, 'marker-end': `url(#${mk})` }, h('title', edgeTitle(e))),
      e.live && e.rps > 0 ? h('path.flow', { d: e.d, style: { animationDuration: `${Math.max(0.35, 1.6 - Math.log10(1 + e.rps) * 0.6)}s` } }) : null);
  });
  const nodes = L.nodes.map((n) => {
    const dim = near && !near.has(n.id) ? { opacity: '.3' } : null;
    const tone = n.tone || 'off';
    const icon = n.type === 'service' ? h('path', { d: `M${n.x + 15},${n.y + n.h / 2 - 7} l7,7 l-7,7 l-7,-7 z`, class: 'tone-' + (n.routed ? 'good' : 'off'), style: { opacity: n.routed ? '1' : '.9' } })
      : n.type === 'external' ? h('circle', { cx: n.x + 15, cy: n.y + n.h / 2, r: 5, class: 'tone-off' })
        : h('rect', { x: n.x + 9, y: n.y + n.h / 2 - 6, width: 12, height: 12, rx: 3, class: `tone-${tone}` });
    const badge = n.type === 'workload' && !n.proxied && !n.ambient ? 'NO PROXY' : n.type === 'gateway' ? 'GATEWAY' : n.ambient ? 'AMBIENT' : '';
    return h('g', { class: `node ${n.type}${sel && sel.id === n.id ? ' sel' : ''}`, style: dim, on: { click: () => pick(n.id) } },
      h('rect.box', { x: n.x, y: n.y, width: n.w, height: n.h, rx: 9 }),
      icon,
      h('text.n', { x: n.x + 30, y: n.y + 19 }, trunc(n.label, 22)),
      h('text.s', { x: n.x + 30, y: n.y + 34 }, trunc(n.type === 'service' ? `service${n.sub ? ` · ${n.sub}` : ''}` : n.sub || '', badge ? 18 : 28)),
      badge ? h('text.badge', { x: n.x + n.w - 8, y: n.y + 34, 'text-anchor': 'end', class: badge === 'NO PROXY' ? 'tone-warn' : 'tone-off', style: { fill: badge === 'NO PROXY' ? 'var(--warn)' : 'var(--faint)' } }, badge) : null,
      h('title', `${n.type} ${n.ns ? `${n.ns}/` : ''}${n.name}${n.state ? ` · ${n.state}` : ''}`));
  });
  return h('svg.i-graph', { width: L.width, height: L.height, viewBox: `0 0 ${L.width} ${L.height}` }, defs, h('g', edges), h('g', nodes), h('g', labs));
}

const trunc = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

function edgeLabel(x, y, text, tone, icon) {
  const w = text.length * 6.3 + 12 + (icon ? 14 : 0);
  return h('g', { class: `elabel ${tone || ''}` },
    h('rect', { x: x - w / 2, y: y - 9, width: w, height: 18, rx: 9 }),
    icon ? h('g', { transform: `translate(${x - w / 2 + 6},${y - 6}) scale(0.75)`, style: { color: icon === 'unlock' ? 'var(--warn)' : 'var(--ok)' } }, svgIcon(icon, 16)) : null,
    h('text', { x: x + (icon ? 7 : 0), y: y + 3.5, 'text-anchor': 'middle' }, text));
}

function edgeTitle(e) {
  if (e.live) {
    const codes = Object.entries(e.codes || {}).filter(([, v]) => v > 0).map(([c, v]) => `${c}: ${rateWords(v)}`).join(', ');
    return `${rateWords(e.rps || 0)}${codes ? ` (${codes})` : ''}${e.mtls ? ' · mTLS' : ''}${e.plain ? ' · plain text' : ''}`;
  }
  if (e.kind === 'allowed') return `may call, by ${e.policy}`;
  return e.weight != null ? `${e.weight}% of its first route` : 'routes to its pods';
}

// side: the selected node's details.
function side(api, n, L, close) {
  const ins = L.edges.filter((e) => e.to === n.id);
  const outs = L.edges.filter((e) => e.from === n.id);
  const name = (id) => (L.nodes.find((x) => x.id === id) || { label: id }).label;
  const kind = n.type === 'service' ? { group: '', kind: 'Service' } : n.type === 'external' ? null : { group: 'apps', kind: 'Deployment' };
  const row = (e, other) => h('div.i-li', h('span.i-grow.i-ellipsis', name(other)), e.live ? chip(rateWords(e.rps || 0), e.err ? 'bad' : 'good') : e.kind === 'allowed' ? chip('may call') : e.weight != null ? chip(`${e.weight}%`) : chip('routes'));
  return h('div.i-side',
    h('div.i-spread', h('div', h('div.i-label', n.type), h('b', n.label)), h('button.i-btn.ghost.small', { on: { click: close } }, svgIcon('x', 12))),
    n.ns ? h('div.i-mono.i-muted.i-small', n.ns) : null,
    n.state ? h('div.i-row', dot(n.tone), h('span.i-small', n.state)) : null,
    ins.length ? h('div', h('div.i-label', 'In'), h('div.i-list', ins.map((e) => row(e, e.from)))) : null,
    outs.length ? h('div', h('div.i-label', 'Out'), h('div.i-list', outs.map((e) => row(e, e.to)))) : null,
    kind && n.ns ? h('div.i-row', link(api, { ...kind, namespace: n.ns, name: n.name }, 'Open', { tab: 'mesh' })) : null);
}
