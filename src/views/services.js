// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// The Services page: per service, what happens to a request to it, as a
// chain (routing, destination rule, mTLS, authorization, pods), with the
// objects behind each stage; and the same as the Mesh tab of a Service's
// page.

import { arr, nameOf, nsOf, obj, refOf, shortHost } from '../k8s.js';
import { chain, chainWords, services as servicesOf } from '../services.js';
import { about, validate } from '../validate.js';
import { card, chip, dot, empty, go, h, link, MODE_TONE, muted, search, section, svgIcon } from '../ui.js';
import { findingRow } from './validation.js';
import { view } from './common.js';

const STRIP_TITLE = { route: 'Route', policy: 'Rule', mtls: 'mTLS', authz: 'Access', pods: 'Pods' };
const STAGE_ICON = { route: 'route', policy: 'layers', mtls: 'lock', authz: 'shield', pods: 'box' };

// chainView draws a service's chain, top to bottom.
export function chainView(api, stages) {
  return h('div.i-chain', stages.map((st) => h('div.i-stage',
    h('div.i-stage-mark', { class: st.tone }, svgIcon(STAGE_ICON[st.id], 14)),
    h('div.i-stage-body',
      h('div.i-stage-title', st.title, h('span.i-row.i-small', { style: { fontWeight: 400 } }, ...st.objects.slice(0, 4).map((o) => link(api, o, o.name)))),
      st.lines.map((l) => [h('div.i-stage-line', { class: l.tone || '' }, l.text), l.sub ? h('div.i-stage-sub', l.sub) : null])))));
}

// strip: the chain in one line, for the head of a service.
export function strip(stages) {
  const words = {
    route: (s) => (s.objects.length ? `${s.objects[0].kind === 'HTTPRoute' ? 'HTTPRoute' : 'VirtualService'} ${s.objects[0].name}` : 'default route'),
    policy: (s) => (s.objects.length ? `${s.objects[0].name}` : 'Istio’s defaults'),
    mtls: (s) => (s.lines.find((l) => /pods take/.test(l.text)) || s.lines[0]).text.replace(/^its pods take /, ''),
    authz: (s) => (s.objects.length ? `${s.objects.length} polic${s.objects.length === 1 ? 'y' : 'ies'}` : (s.lines[0] || {}).text.replace(/:.*/, '')),
    pods: (s) => (s.lines[0] ? s.lines.map((l) => l.text).join(' · ') : '—'),
  };
  return h('div.i-strip', stages.map((s) => h('div.i-strip-step',
    h('div.t', h('span', { style: { color: s.tone === 'bad' ? 'var(--danger)' : s.tone === 'warn' ? 'var(--warn)' : s.tone === 'good' ? 'var(--ok)' : 'var(--faint)' } }, svgIcon(STAGE_ICON[s.id], 12)), STRIP_TITLE[s.id] || s.title),
    h('div.v.i-ellipsis', { title: s.lines.map((l) => l.text).join('\n') }, words[s.id](s)))));
}

// detail: one service, whole.
export function detail(api, snap, s, { head = true } = {}) {
  const stages = chain(s, snap);
  const fs = [...about(validate(snap), refOf('Service', s.svc)), ...s.vs.flatMap((v) => about(validate(snap), refOf('VirtualService', v))), ...(s.dr ? about(validate(snap), refOf('DestinationRule', s.dr)) : [])];
  const uniq = [...new Map(fs.map((f) => [f.title, f])).values()];
  const actions = h('div.i-row',
    h('button.i-btn.small', { on: { click: () => go(api, 'flow/canary') }, title: 'Subsets by version and weights, step by step' }, svgIcon('route', 12), 'Shift traffic'),
    h('button.i-btn.small', { on: { click: () => go(api, 'flow/allow-access') } }, svgIcon('shield', 12), 'Allow access'),
    h('button.i-btn.small', { on: { click: () => go(api, 'flow/fault') } }, svgIcon('pulse', 12), 'Fault, timeout, retries'),
    h('button.i-btn.small', { on: { click: () => go(api, 'flow/expose') } }, svgIcon('ext', 12), 'Expose'));
  return [
    head ? h('div.i-spread', h('div.i-head', h('h2', s.name), chip(s.namespace, 'mono'), s.inMesh ? chip('in the mesh', 'good') : chip('no proxy', ''), ...s.ports.map((p) => chip(`${p.port}${p.proto ? `/${p.proto}` : '/?'}`, p.proto ? 'mono' : 'warn', p.proto ? `${p.name || ''}` : 'No protocol in its name: Istio sniffs it'))), link(api, refOf('Service', s.svc), 'Open the Service')) : null,
    head ? h('div.i-mono.i-muted.i-small', s.host) : null,
    strip(stages),
    h('div.i-grid',
      h('div.i-c7', card('', section(`What happens to a request to ${s.name}`, h('button.i-btn.ghost.small', { title: 'Copy the chain as text', on: { click: (e) => { (api.clipboard ? api.clipboard.writeText(chainWords(stages)) : navigator.clipboard.writeText(chainWords(stages))).catch(() => {}); e.currentTarget.textContent = 'Copied'; } } }, 'Copy'), chainView(api, stages)))),
      h('div.i-c5', h('div.i', { style: { gap: '14px' } },
        card('', section('Do', null, actions)),
        uniq.length ? card('flat', h('div', { style: { padding: '12px 14px 4px' } }, h('h3', 'Findings')), uniq.map((f) => findingRow(api, f))) : null,
        card('', section('Behind it', null, h('div.i-list', s.backing.length ? s.backing.map((w) => h('div.i-li',
          dot(w.missing.length || w.outdated.length ? 'warn' : w.proxied ? 'good' : 'off'),
          h('div.i-grow', link(api, { group: 'apps', kind: w.kind, namespace: w.namespace, name: w.name }, w.name, { tab: 'mesh' }), h('div.i-tiny.i-muted', `${w.kind} · ${w.pods.length} pod${w.pods.length === 1 ? '' : 's'}${w.labels.version ? ` · version ${w.labels.version}` : ''} · sa ${w.serviceAccount}`)),
          chip(w.proxied ? `proxy ${w.versions.join(', ')}` : w.ambient ? 'ambient' : 'no proxy', w.proxied ? '' : 'warn'))) : [h('div.i-li.i-muted.i-small', 'No pod.')]))),
        s.gatewayVs.length || s.gatewayRoutes.length ? card('', section('From outside', null, h('div.i-list',
          s.gatewayVs.map((v) => h('div.i-li', h('span.i-muted.i-small', 'VirtualService'), link(api, refOf('VirtualService', v), nameOf(v)), h('span.i-grow'), h('span.i-mono.i-small', arr(obj(v.spec).hosts).join(', ')))),
          s.gatewayRoutes.map((r) => h('div.i-li', h('span.i-muted.i-small', 'HTTPRoute'), link(api, refOf('HTTPRoute', r), nameOf(r)), h('span.i-grow'), h('span.i-mono.i-small', arr(obj(r.spec).hostnames).join(', ') || arr(obj(r.spec).parentRefs).map((p) => p.name).join(', '))))))) : null,
        s.otherDrs.length ? h('div.i-note', svgIcon('info', 14), h('span', `${s.otherDrs.length} more DestinationRule${s.otherDrs.length > 1 ? 's' : ''} name this host (${s.otherDrs.map((d) => `${nsOf(d)}/${nameOf(d)}`).join(', ')}): clients in ${[...new Set(s.otherDrs.map(nsOf))].join(', ')} get ${s.otherDrs.length > 1 ? 'those' : 'that one'} instead.`)) : null))),
  ];
}

export const servicesPage = view({
  every: 30000,
  state: () => ({ sel: '', q: '', all: false }),
  draw({ data: snap, props, state, set, api }) {
    const ns = props.ns || '';
    const list = servicesOf(snap).filter((s) => (!ns || s.namespace === ns) && (state.all || ns || s.inMesh || s.vs.length || s.dr));
    const q = state.q.trim().toLowerCase();
    const shown = list.filter((s) => !q || `${s.name} ${s.namespace}`.toLowerCase().includes(q));
    if (!list.length) return card('', empty(ns ? `No service in ${ns}` : 'No service in the mesh', 'Services whose pods have a proxy, or that have routes or a destination rule, are listed here.', ns ? null : h('button.i-btn', { on: { click: () => set({ all: true }) } }, 'Show all services')));
    const sel = shown.find((s) => `${s.namespace}/${s.name}` === state.sel) || shown[0];
    const master = h('div.i-master', card('flat',
      h('div', { style: { padding: '10px', borderBottom: '1px solid var(--i-line)' } }, search(state.q, (v) => set({ q: v }), 'Filter services…')),
      h('div.i-pick', shown.map((s) => {
        const st = chain(s, snap);
        const worst = st.some((x) => x.tone === 'bad') ? 'bad' : st.some((x) => x.tone === 'warn') ? 'warn' : 'good';
        return h('div.i-pick-item', { class: s === sel ? 'on' : '', on: { click: () => set({ sel: `${s.namespace}/${s.name}` }) } },
          h('span.i-pick-name.i-ellipsis', s.name), h('span', dot(s.inMesh ? worst : 'off', s.inMesh ? '' : 'no proxy')),
          h('span.i-pick-sub', ns ? null : h('span.i-mono', s.namespace), s.vs.length ? chip('routed', 'accent') : null, s.dr && arr(s.dr.spec.subsets).length ? chip(`${s.dr.spec.subsets.length} subsets`) : null, s.aps.length ? chip(`${s.aps.length} AP`) : null, h('span', { style: { marginLeft: 'auto' } }, chip(s.mtls.mode, MODE_TONE[s.mtls.mode]))));
      })),
      !ns ? h('div', { style: { padding: '8px 12px', borderTop: '1px solid var(--i-line)' } }, h('label.i-row.i-small.i-muted', h('input', { type: 'checkbox', checked: state.all, on: { change: (e) => set({ all: e.target.checked }) } }), 'Also services outside the mesh')) : null));
    return h('div.i-md', master, h('div.i', sel ? detail(api, snap, sel) : empty('Pick a service')));
  },
});

// serviceTab: the Mesh tab of a Service's page.
export const serviceTab = view({
  every: 30000,
  draw({ data: snap, props, api }) {
    const o = props.object;
    const s = servicesOf(snap).find((x) => x.name === nameOf(o) && x.namespace === nsOf(o));
    if (!s) return empty('Not found', 'The service is not in the snapshot.');
    return detail(api, snap, s, { head: false });
  },
});

export { shortHost, muted };
