// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// Proxies: the Proxies page (every sidecar, its version and its sync
// with istiod), a Pod's Proxy tab (its sync, health and configuration as
// tables), a workload's and a namespace's Mesh tab.

import { arr, labelsOf, nameOf, nsOf, obj, refOf } from '../k8s.js';
import { controlPlane, inMesh, mtls as mtlsOf, namespaceMode, podProxy, workloads as workloadsOf, workloadState } from '../mesh.js';
import { apWords, policyApplies, services as servicesOf } from '../services.js';
import { about, inNamespace, validate } from '../validate.js';
import { computed, readDump } from '../envoy.js';
import { fetchStats, PROXY_METRICS, proxyHealth } from '../stats.js';
import { card, chip, dot, duration, empty, go, h, kv, link, liveRefusal, MODE_TONE, MODE_WORDS, muted, search, section, svgIcon, table } from '../ui.js';
import { findingRow } from './validation.js';
import { strip } from './services.js';
import { chain } from '../services.js';
import { view } from './common.js';

const readHealth = async (api, pod) => {
  const r = await fetchStats(api, nsOf(pod), nameOf(pod), { port: 15020, names: PROXY_METRICS });
  return r.ok ? { ok: true, health: proxyHealth(r.metrics) } : r;
};

const syncChip = (h_) => {
  if (!h_) return muted('…');
  if (!h_.ok) return chip('unknown', '', h_.error);
  const x = h_.health;
  if (x.rejected) return chip(`${x.rejected} rejected`, 'bad', 'istiod sent configuration this proxy refused: see its log');
  return chip('synced', 'good', `clusters ${x.cds.success ?? '?'} and listeners ${x.lds.success ?? '?'} updates accepted${x.updatedAt ? `; last ${new Date(x.updatedAt).toLocaleString()}` : ''}`);
};

// ------------------------------------------------------------ the page --

export const proxiesPage = view({
  every: 30000,
  state: () => ({ q: '', health: new Map(), reading: false, refused: null }),
  draw({ data: snap, props, state, set, api }) {
    const ns = props.ns || '';
    const cp = controlPlane(snap);
    const tls = mtlsOf(snap, cp);
    const ws = workloadsOf(snap, cp).filter((w) => !ns || w.namespace === ns);
    const rows = ws.flatMap((w) => w.pods.filter((p) => p.proxy.kind === 'sidecar').map((p) => ({ w, ...p, rev: cp.revisionOf(p.proxy.revision) })));
    const q = state.q.trim().toLowerCase();
    const shown = rows.filter((r) => !q || `${nameOf(r.pod)} ${r.w.name} ${nsOf(r.pod)} ${r.proxy.version}`.toLowerCase().includes(q));
    if (!state.reading && !state.health.size && rows.length) {
      state.reading = true;
      Promise.all(rows.slice(0, 40).map(async (r) => [`${nsOf(r.pod)}/${nameOf(r.pod)}`, await readHealth(api, r.pod)])).then((pairs) => {
        const m = new Map(pairs);
        const bad = pairs.length && pairs.every(([, x]) => !x.ok) ? pairs[0][1] : null;
        set({ health: m, refused: bad });
      });
    }
    if (!rows.length) return card('', empty(ns ? `No proxy in ${ns}` : 'No proxy in the cluster', 'A pod gets a sidecar when it starts in a namespace in the mesh.', h('button.i-btn.primary', { on: { click: () => go(api, 'flow/join-mesh') } }, svgIcon('play', 12), 'Add a namespace to the mesh')));
    const missing = ws.flatMap((w) => w.missing.map((p) => ({ w, pod: p })));
    return [
      h('div.i-spread', h('div.i-row', chip(`${rows.length} proxies`), chip(`istiod ${cp.version || '?'}`, 'accent'), rows.some((r) => r.rev && r.proxy.version !== r.rev.version) ? chip(`${rows.filter((r) => r.rev && r.proxy.version !== r.rev.version).length} older than istiod`, 'warn') : null, missing.length ? chip(`${missing.length} pods without one`, 'warn') : null), search(state.q, (v) => set({ q: v }), 'Filter by pod, workload, version…')),
      state.refused ? h('div.i-note.warn', svgIcon('alert', 14), h('span', h('b', 'Sync unknown. '), liveRefusal(state.refused.error, state.refused.status))) : null,
      card('flat', table([
        { name: 'Pod', get: (r) => h('span.i-row', dot(r.proxy.ready ? 'good' : 'warn'), link(api, refOf('Pod', r.pod), nameOf(r.pod), { tab: 'proxy' })) },
        { name: 'Workload', get: (r) => h('span', r.w.name, ns ? null : h('span.i-muted.i-mono.i-small', `  ${r.w.namespace}`)) },
        { name: 'Revision', get: (r) => h('span.i-mono', r.proxy.revision) },
        { name: 'Version', get: (r) => (r.rev && r.proxy.version !== r.rev.version ? chip(`${r.proxy.version} → ${r.rev.version}`, 'warn', 'older than its istiod: restart the pod') : h('span.i-mono', r.proxy.version)) },
        { name: 'Sidecar', get: (r) => h('span.i-muted.i-small', r.proxy.native ? 'native' : 'container') },
        { name: 'mTLS in', get: (r) => { const m = tls.forPod(r.pod).mode; return chip(m, MODE_TONE[m]); } },
        { name: 'Sync', get: (r) => syncChip(state.health.get(`${nsOf(r.pod)}/${nameOf(r.pod)}`) || (state.refused ? { ok: false, error: '' } : null)) },
        { name: 'Restarts', cls: 'num', get: (r) => String(r.proxy.restarts) },
      ], shown, { onRow: (r) => api.navigate({ ...refOf('Pod', r.pod), tab: 'proxy' }).catch(() => {}) })),
    ];
  },
});

// ------------------------------------------------------------ a pod --

const TABLES = {
  listeners: [['Name', 'name', 'mono'], ['Address', 'address', 'mono'], ['Kind', 'kind'], ['Direction', 'direction'], ['Routes', 'routes', 'mono'], ['TCP to', 'tcp', 'mono wrap']],
  routes: [['Config', 'config', 'mono'], ['Virtual host', 'host', 'mono wrap'], ['Match', 'match', 'mono'], ['To', 'to', 'mono wrap'], ['Timeout', 'timeout', 'mono'], ['Retries', 'retries'], ['From', 'name', 'mono']],
  clusters: [['Name', 'name', 'mono wrap'], ['Type', 'type'], ['Load balancing', 'lb'], ['TLS', 'tls'], ['Outlier', 'outlier']],
  endpoints: [['Cluster', 'cluster', 'mono wrap'], ['Address', 'address', 'mono'], ['Health', 'health'], ['Zone', 'locality', 'mono']],
  secrets: [['Name', 'name', 'mono'], ['What', 'kind'], ['Value', 'value']],
};
const mark = (text, q) => {
  const s = String(text ?? '');
  if (!q) return s;
  const i = s.toLowerCase().indexOf(q);
  return i < 0 ? s : [s.slice(0, i), h('mark', s.slice(i, i + q.length)), s.slice(i + q.length)];
};

export const proxyTab = view({
  state: () => ({ tab: 'clusters', q: '', health: null, dump: null }),
  async load(api, props) {
    const { cached } = await import('../load.js');
    return cached(api);
  },
  draw({ data: snap, props, state, set, api }) {
    const pod = props.object;
    const px = podProxy(pod);
    const cp = controlPlane(snap);
    const nsm = namespaceMode(arr(snap.namespaces).find((n) => nameOf(n) === nsOf(pod)) || {}, cp);
    if (px.kind !== 'sidecar') {
      return card('', empty(px.kind === 'ambient' ? 'Ambient: ztunnel carries its traffic' : 'This pod has no proxy',
        px.kind === 'ambient' ? 'It has no sidecar; mTLS and L4 policy are done by ztunnel on its node, L7 by a waypoint if its namespace uses one.'
          : inMesh(nsm) ? `${nsOf(pod)} is in the mesh (${nsm.label}), but this pod started without a sidecar: it started before the label, or opted out (sidecar.istio.io/inject=false). Restart its workload to get one.`
            : `${nsOf(pod)} is not in the mesh: its pods start without a sidecar.`,
        inMesh(nsm) ? null : h('button.i-btn', { on: { click: () => go(api, 'flow/join-mesh') } }, svgIcon('play', 12), 'Add the namespace to the mesh')));
    }
    if (!state.health) { state.health = { pending: true }; readHealth(api, pod).then((r) => set({ health: r })); }
    if (!state.dump) { state.dump = { pending: true }; readDump(api, nsOf(pod), nameOf(pod)).then((r) => set({ dump: r })); }
    const rev = cp.revisionOf(px.revision);
    const tls = mtlsOf(snap, cp).forPod(pod);
    const hx = state.health;
    const hv = hx && hx.ok ? hx.health : null;
    const xds = h('div.i-xds',
      h('div', h('div.k', 'Proxy'), h('div.v', h('span.i-mono', px.version), rev && rev.version !== px.version ? chip(`istiod ${rev.version}`, 'warn') : chip('current', 'good'))),
      h('div', h('div.k', 'Revision'), h('div.v', h('span.i-mono', px.revision), rev ? null : chip('gone', 'bad'))),
      h('div', h('div.k', 'Clusters (CDS)'), h('div.v', hv ? [dot(hv.cds.rejected ? 'bad' : 'good'), `${hv.cds.success ?? '—'} accepted`, hv.cds.rejected ? chip(`${hv.cds.rejected} rejected`, 'bad') : null] : muted(hx && hx.pending ? '…' : '—'))),
      h('div', h('div.k', 'Listeners (LDS)'), h('div.v', hv ? [dot(hv.lds.rejected ? 'bad' : 'good'), `${hv.lds.success ?? '—'} accepted`, hv.lds.rejected ? chip(`${hv.lds.rejected} rejected`, 'bad') : null] : muted(hx && hx.pending ? '…' : '—'))),
      h('div', h('div.k', 'Last update'), h('div.v', hv && hv.updatedAt ? new Date(hv.updatedAt).toLocaleTimeString() : muted('—'))),
      h('div', h('div.k', 'Certificate'), h('div.v', hv && hv.certExpiresIn != null ? [dot(hv.certExpiresIn < 3600 ? 'warn' : 'good'), `renews in ${duration(hv.certExpiresIn)}`] : muted('—'))),
      h('div', h('div.k', 'mTLS in'), h('div.v', chip(tls.mode, MODE_TONE[tls.mode], MODE_WORDS[tls.mode]))),
      h('div', h('div.k', 'Authorization'), h('div.v', hv && Object.keys(hv.rbac).length ? [hv.rbac.allowed ? chip(`${Math.round(hv.rbac.allowed)} allowed`, 'good') : null, hv.rbac.denied ? chip(`${Math.round(hv.rbac.denied)} denied since it started`, 'bad') : chip('nothing denied', 'good'), hv.rbac['dry run denied'] ? chip(`${Math.round(hv.rbac['dry run denied'])} a dry run would deny`, 'warn') : null] : muted('—'))));
    const healthNote = hx && !hx.pending && !hx.ok ? h('div.i-note.warn', svgIcon('alert', 14), h('span', h('b', 'Its sync and health could not be read. '), liveRefusal(hx.error, hx.status))) : null;
    const d = state.dump;
    const t = d && d.ok ? d.tables : computed(snap, pod);
    const q = state.q.trim().toLowerCase();
    const cols = TABLES[state.tab];
    const rows = (t[state.tab] || []).filter((r) => !q || cols.some(([, k]) => String(r[k] ?? '').toLowerCase().includes(q)));
    const tabs = h('div.i-tabs', Object.keys(TABLES).map((k) => h('button', { class: state.tab === k ? 'on' : '', on: { click: () => set({ tab: k }) } }, k[0].toUpperCase() + k.slice(1), h('span.n', String((t[k] || []).length)))));
    const source = d && d.pending ? muted('Reading Envoy’s config_dump…')
      : t.source === 'envoy' ? h('span.i-row.i-small', dot('good'), 'From Envoy’s config_dump; certificates and keys masked.')
        : h('span.i-row.i-small.i-muted', dot('info'), 'Worked out of the mesh’s objects, as istiod builds it: Envoy’s admin port is bound to localhost, so its own config_dump cannot be read through the API server.');
    const findings = about(validate(snap), { kind: 'Deployment', namespace: nsOf(pod), name: workloadsOf(snap, cp).find((w) => w.pods.some((p) => p.pod.metadata.uid === pod.metadata.uid))?.name || '' });
    return [
      xds, healthNote,
      findings.length ? card('flat', findings.map((f) => findingRow(api, f))) : null,
      card('flat', h('div', { style: { padding: '12px 14px 0' } }, h('div.i-spread', h('h3', 'Configuration'), search(state.q, (v) => set({ q: v }), 'Search names, hosts, addresses…'))), h('div', { style: { padding: '4px 14px 0' } }, source), h('div', { style: { padding: '8px 6px 0' } }, tabs),
        table(cols.map(([name, k, cls]) => ({ name, cls: cls || '', get: (r) => mark(r[k], q) })), rows.slice(0, 300), { dense: true, empty: q ? 'Nothing matches.' : 'None.' }),
        rows.length > 300 ? h('div.i-table-empty', `${rows.length - 300} more: search to narrow them.`) : null),
    ];
  },
});

// ------------------------------------------------------------ a workload --

export const workloadTab = view({
  every: 20000,
  draw({ data: snap, props, api }) {
    const o = props.object;
    const kindName = o.kind || (props.kind && props.kind.kind) || 'Deployment';
    const cp = controlPlane(snap);
    const tls = mtlsOf(snap, cp);
    const w = workloadsOf(snap, cp).find((x) => x.kind === kindName && x.namespace === nsOf(o) && x.name === nameOf(o));
    const nsm = namespaceMode(arr(snap.namespaces).find((n) => nameOf(n) === nsOf(o)) || {}, cp);
    if (!w) return card('', empty('No pod runs', `${kindName} ${nameOf(o)} has no running pod now.`));
    const st = workloadState(w);
    const pod0 = w.pods[0].pod;
    const pa = tls.forPod(pod0);
    const svcs = servicesOf(snap, cp).filter((s) => s.backing.some((b) => b.key === w.key));
    const aps = arr(snap.authorizationpolicies).filter((a) => policyApplies(a, pod0, cp.rootNamespace));
    const fs = about(validate(snap), { kind: w.kind, namespace: w.namespace, name: w.name });
    const optOut = (labelsOf(obj(obj(o.spec).template)).length, obj(obj(obj(o.spec).template).metadata).labels || {})['sidecar.istio.io/inject'] === 'false';
    return [
      h('div.i-stats',
        h('div.i-stat', h('div.i-stat-label', 'In the mesh'), h('div.i-stat-value', { style: { fontSize: '15px', paddingTop: '4px' } }, h('span.i-row', dot(st.tone), st.label)), h('div.i-stat-sub', nsm.label || (optOut ? 'opted out' : 'namespace not in the mesh'))),
        h('div.i-stat', h('div.i-stat-label', 'Proxies'), h('div.i-stat-value', `${w.proxied}/${w.pods.length}`), h('div.i-stat-sub', w.versions.join(', ') || '—')),
        h('div.i-stat', h('div.i-stat-label', 'Identity'), h('div.i-stat-value', { style: { fontSize: '13px', paddingTop: '6px' } }, h('span.i-mono', `${cp.trustDomain}/ns/${w.namespace}/sa/${w.serviceAccount}`))),
        h('div.i-stat', h('div.i-stat-label', 'mTLS in'), h('div.i-stat-value', { style: { fontSize: '15px', paddingTop: '4px' } }, chip(pa.mode, MODE_TONE[pa.mode])), h('div.i-stat-sub', pa.source ? `${pa.from} policy ${nameOf(pa.source)}` : 'default'))),
      fs.length ? card('flat', fs.map((f) => findingRow(api, f))) : null,
      st.tone === 'warn' ? h('div.i-note.warn', svgIcon('alert', 14), h('span', st.text, ' Use ', h('b', 'Restart to get the proxy'), ' above.')) : null,
      card('flat', h('div', { style: { padding: '12px 14px 4px' } }, h('h3', 'Its pods')), table([
        { name: 'Pod', get: (p) => h('span.i-row', dot(p.proxy.kind === 'sidecar' ? (p.proxy.ready ? 'good' : 'warn') : p.wants ? 'warn' : 'off'), link(api, refOf('Pod', p.pod), nameOf(p.pod), { tab: 'proxy' })) },
        { name: 'Proxy', get: (p) => (p.proxy.kind === 'sidecar' ? h('span.i-mono', `${p.proxy.version} · ${p.proxy.revision}`) : p.wants ? chip('missing', 'warn') : muted('none')) },
        { name: 'IP', get: (p) => h('span.i-mono', obj(p.pod.status).podIP || '') },
        { name: 'Restarts', cls: 'num', get: (p) => String(p.proxy.restarts) },
      ], w.pods, { dense: true })),
      svcs.length ? card('', section('Services it backs', null, ...svcs.map((s) => h('div.i', { style: { gap: '6px' } }, h('div.i-row', link(api, refOf('Service', s.svc), s.name, { tab: 'mesh' }), h('span.i-mono.i-muted.i-small', s.host)), strip(chain(s, snap, cp)))))) : null,
      card('', section('Policies that apply', null, aps.length ? h('div.i-list', aps.map((a) => h('div.i-li', chip(obj(a.spec).action || 'ALLOW', (obj(a.spec).action || 'ALLOW') === 'DENY' ? 'bad' : ''), h('div.i-grow', link(api, refOf('AuthorizationPolicy', a), nameOf(a)), h('div.i-tiny.i-muted', apWords(a).join('; ')))))) : muted('No AuthorizationPolicy: every workload in the mesh may call it.'))),
    ];
  },
});

// ------------------------------------------------------------ a namespace --

export const namespaceTab = view({
  every: 20000,
  draw({ data: snap, props, api }) {
    const n = props.object;
    const name = nameOf(n);
    const cp = controlPlane(snap);
    const m = namespaceMode(arr(snap.namespaces).find((x) => nameOf(x) === name) || n, cp);
    const tls = mtlsOf(snap, cp).nsMode(name);
    const ws = workloadsOf(snap, cp).filter((w) => w.namespace === name);
    const fs = inNamespace(validate(snap), name);
    const pods = ws.reduce((a, w) => a + w.pods.length, 0);
    const proxied = ws.reduce((a, w) => a + w.proxied + w.ambient, 0);
    const cfg = ['virtualservices', 'destinationrules', 'peerauthentications', 'authorizationpolicies', 'requestauthentications', 'sidecars', 'serviceentries', 'telemetries'].flatMap((k) => arr(snap[k]).filter((o) => nsOf(o) === name));
    return [
      h('div.i-stats',
        h('div.i-stat', h('div.i-stat-label', 'Mode'), h('div.i-stat-value', { style: { fontSize: '15px', paddingTop: '4px' } }, m.mode === 'sidecar' ? 'sidecar' : m.mode === 'ambient' ? 'ambient' : m.mode === 'off' ? 'opted out' : 'not in the mesh'), h('div.i-stat-sub.i-mono', m.label || 'no injection label')),
        h('div.i-stat', h('div.i-stat-label', 'Revision'), h('div.i-stat-value', { style: { fontSize: '15px', paddingTop: '4px' } }, m.revision || '—'), h('div.i-stat-sub', m.tag ? `through tag ${m.tag}` : m.unknownRevision ? 'not there!' : '')),
        h('div.i-stat', { class: proxied < pods && inMesh(m) ? 'warn' : '' }, h('div.i-stat-label', 'Pods with a proxy'), h('div.i-stat-value', `${proxied}/${pods}`)),
        h('div.i-stat', h('div.i-stat-label', 'mTLS'), h('div.i-stat-value', { style: { fontSize: '15px', paddingTop: '4px' } }, chip(tls.mode, MODE_TONE[tls.mode], MODE_WORDS[tls.mode])), h('div.i-stat-sub', tls.from === 'namespace' ? `PeerAuthentication ${nameOf(tls.source)}` : tls.from === 'mesh' ? 'mesh-wide' : 'default'))),
      h('div.i-row',
        !inMesh(m) ? h('button.i-btn.primary', { on: { click: () => go(api, 'flow/join-mesh') } }, svgIcon('play', 12), 'Add it to the mesh') : null,
        inMesh(m) && tls.mode !== 'STRICT' ? h('button.i-btn', { on: { click: () => go(api, 'flow/strict-mtls') } }, svgIcon('lock', 12), 'Make mTLS strict') : null,
        inMesh(m) && cp.revisions.length > 1 ? h('button.i-btn', { on: { click: () => go(api, 'flow/revision-upgrade') } }, svgIcon('refresh', 12), 'Switch revision') : null,
        h('button.i-btn.ghost', { on: { click: () => go(api, 'page/graph') } }, svgIcon('pulse', 12), 'Traffic graph')),
      fs.length ? card('flat', fs.map((f) => findingRow(api, f))) : null,
      card('flat', h('div', { style: { padding: '12px 14px 4px' } }, h('h3', 'Workloads')), table([
        { name: 'Workload', get: (w) => h('span.i-row', dot(workloadState(w).tone), ['Deployment', 'StatefulSet', 'DaemonSet'].includes(w.kind) ? link(api, { group: 'apps', kind: w.kind, namespace: w.namespace, name: w.name }, w.name, { tab: 'mesh' }) : w.name) },
        { name: 'Kind', get: (w) => muted(w.kind) },
        { name: 'Pods', cls: 'num', get: (w) => String(w.pods.length) },
        { name: 'Proxy', get: (w) => { const s = workloadState(w); return chip(s.label, s.tone === 'good' ? '' : s.tone, s.text); } },
        { name: 'Version', get: (w) => h('span.i-mono', w.versions.join(', ')) },
      ], ws, { dense: true, empty: 'No pod runs here.' })),
      cfg.length ? card('', section('Istio configuration here', null, h('div.i-list', cfg.map((o) => h('div.i-li', h('span.i-muted.i-small', { style: { width: '150px' } }, o.kind), link(api, refOf(o.kind, o, o.apiVersion.split('/')[0]), nameOf(o))))))) : null,
    ];
  },
});

export { kv };
