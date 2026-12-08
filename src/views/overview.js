// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// The perspective's home: the mesh at a glance. The control plane and its
// health, the data plane (which namespaces are in the mesh, how, and how
// many of their pods have a proxy, of which version), the mTLS posture,
// what needs attention (the plugin's own validation) and what changed in
// the mesh's configuration lately.

import { arr, changedAt, changedBy, nameOf, nsOf, plural, refOf } from '../k8s.js';
import { inMesh, summary } from '../mesh.js';
import { counts, inNamespace, validate } from '../validate.js';
import { ago } from '../k8s.js';
import { bar, card, chip, dot, empty, go, h, kv, link, MODE_TONE, MODE_WORDS, muted, routeLink, section, stat, svgIcon, table } from '../ui.js';
import { findingRow } from './validation.js';
import { view } from './common.js';

const CONFIG_KINDS = ['virtualservices', 'destinationrules', 'gateways', 'serviceentries', 'sidecars', 'peerauthentications', 'authorizationpolicies', 'requestauthentications', 'telemetries', 'httproutes'];

export const overview = view({
  every: 30000,
  draw({ data: snap, props, api }) {
    const ns = props.ns || '';
    const s = summary(snap, ns);
    const fs = inNamespace(validate(snap), ns);
    const c = counts(fs);
    const cp = s.cp;
    const meshNs = s.namespaces.filter(inMesh);
    const oldProxies = s.outdated.length;

    // the strip
    const strip = h('div.i-stats',
      stat('Control plane', cp.revisions.length ? cp.version || '?' : 'none', cp.revisions.length ? `${plural(cp.revisions.length, 'revision')} · ${cp.tone === 'good' ? 'healthy' : 'not ready'}` : 'istiod not found', cp.tone === 'good' ? '' : 'bad'),
      stat(ns ? 'Namespace' : 'In the mesh', ns ? (meshNs.length ? meshNs[0].mode : 'not in the mesh') : String(meshNs.length), ns ? (meshNs[0] ? meshNs[0].label : 'no injection label') : `of ${s.namespaces.length} namespaces`),
      stat('Proxies', String(s.proxies), oldProxies ? `${oldProxies} older than istiod` : `all ${s.versions[0] ? s.versions[0][0] : 'current'}`, oldProxies ? 'warn' : ''),
      stat('Without proxy', String(s.missing.length), s.missing.length ? 'pods in the mesh: restart them' : 'in mesh namespaces', s.missing.length ? 'warn' : ''),
      stat('mTLS', ns ? (s.posture[0] ? s.posture[0].mode : s.tls.nsMode(ns).mode) : s.tls.mesh.mode, ns ? 'in this namespace' : s.tls.mesh.source ? 'mesh-wide policy' : 'mesh-wide default', MODE_TONE[ns ? (s.posture[0] || s.tls.nsMode(ns)).mode : s.tls.mesh.mode] === 'good' ? 'good' : ''),
      stat('Findings', String(c.error + c.warning), c.error ? `${c.error} error${c.error > 1 ? 's' : ''}, ${c.warning} warning${c.warning === 1 ? '' : 's'}` : c.warning ? `${c.warning} warning${c.warning === 1 ? '' : 's'}` : `${c.info} note${c.info === 1 ? '' : 's'}`, c.error ? 'bad' : c.warning ? 'warn' : 'good'),
    );

    // control plane
    const cpCard = card('', section('Control plane', routeLink(api, 'page/proxies', 'Proxies →', 'i-link accent i-small'),
      cp.revisions.length ? table([
        { name: 'Revision', get: (r) => h('span.i-row', dot(r.tone), h('b', r.name), ...r.tags.map((t) => chip(`tag ${t}`, 'accent'))) },
        { name: 'Version', get: (r) => h('span.i-mono', r.version) },
        { name: 'Ready', cls: 'num', get: (r) => `${r.ready}/${r.replicas}` },
        { name: 'Proxies', cls: 'num', get: (r) => String(s.workloads.reduce((a, w) => a + w.pods.filter((p) => p.proxy.kind === 'sidecar' && cp.revisionOf(p.proxy.revision) === r).length, 0)) },
      ], cp.revisions, { dense: true, onRow: (r) => api.navigate({ group: 'apps', kind: 'Deployment', namespace: r.namespace, name: r.deployment }).catch(() => {}) }) : empty('No istiod', 'No istiod deployment is there, or you may not read deployments.'),
      kv([
        ['Trust domain', h('span.i-mono', cp.trustDomain)],
        ['Root namespace', h('span.i-mono', cp.rootNamespace)],
        ['Outbound traffic', cp.outboundPolicy === 'REGISTRY_ONLY' ? chip('registry only', 'good', 'Only hosts the mesh knows (Services, ServiceEntries) can be reached') : chip('allow any', '', 'Unknown hosts are passed through')],
        ['Ambient', cp.ztunnel ? h('span.i-row', dot(cp.ztunnel.ready === cp.ztunnel.desired ? 'good' : 'warn'), `ztunnel ${cp.ztunnel.version} on ${cp.ztunnel.ready}/${cp.ztunnel.desired} nodes`) : muted('not installed (no ztunnel)')],
        cp.cni ? ['CNI', `istio-cni on ${cp.cni.ready}/${cp.cni.desired} nodes`] : null,
        ['Gateways', cp.gateways.length ? cp.gateways.map((g) => `${g.namespace}/${g.name}`).join(', ') : muted('none of Istio’s own')],
      ])));

    // data plane
    const rows = (ns ? s.namespaces : meshNs).map((n) => {
      const ws = s.workloads.filter((w) => w.namespace === n.name);
      const pods = ws.reduce((a, w) => a + w.pods.length, 0);
      const px = ws.reduce((a, w) => a + w.proxied + w.ambient, 0);
      const miss = ws.reduce((a, w) => a + w.missing.length, 0);
      const old = ws.reduce((a, w) => a + w.outdated.length, 0);
      return { n, pods, px, miss, old, mode: s.tls.nsMode(n.name).mode, f: inNamespace(fs, n.name).filter((f) => f.severity !== 'info').length };
    });
    const dpCard = card('', section('Data plane', h('span.i-row.i-small.i-muted', s.versions.map(([v, n]) => chip(`${v} × ${n}`, v === cp.version ? '' : 'warn', v === cp.version ? 'proxies of istiod’s version' : 'proxies of another version than istiod’s'))),
      rows.length ? table([
        { name: 'Namespace', get: (r) => link(api, refOf('Namespace', r.n.object), r.n.name, { tab: 'mesh' }) },
        { name: 'Mode', get: (r) => r.n.mode === 'sidecar' ? chip(r.n.revision ? `sidecar · ${r.n.revision}${r.n.tag ? ` (${r.n.tag})` : ''}` : 'sidecar', 'accent') : r.n.mode === 'ambient' ? chip(`ambient${r.n.waypoint ? ` · ${r.n.waypoint}` : ''}`, 'info') : chip(r.n.mode === 'off' ? 'opted out' : 'not in the mesh') },
        { name: 'Pods with a proxy', width: '30%', get: (r) => h('div.i-row', { style: { flexWrap: 'nowrap' } }, h('div.i-grow', bar(r.pods ? r.px / r.pods : 0, r.miss ? 'warn' : 'good')), h('span.i-num.i-small', { style: { minWidth: '44px', textAlign: 'right' } }, `${r.px}/${r.pods}`)) },
        { name: 'mTLS', get: (r) => chip(r.mode, MODE_TONE[r.mode], MODE_WORDS[r.mode]) },
        { name: '', cls: 'num', get: (r) => r.f ? chip(`${r.f}`, 'warn', `${r.f} findings`) : r.old ? chip('old proxies', 'warn') : '' },
      ], rows, { dense: true, onRow: (r) => api.navigate({ group: '', kind: 'Namespace', name: r.n.name, tab: 'mesh' }).catch(() => {}) })
        : empty(ns ? `${ns} is not in the mesh` : 'No namespace is in the mesh', 'A namespace joins the mesh with the label istio-injection=enabled (or istio.io/rev=<revision>, or istio.io/dataplane-mode=ambient); its pods get a proxy when they start.',
          h('button.i-btn.primary', { on: { click: () => go(api, 'flow/join-mesh') } }, svgIcon('play', 12), 'Add a namespace to the mesh'))));

    // mTLS posture
    const posture = card('', section('mTLS posture', chip(`mesh-wide ${s.tls.mesh.mode}`, MODE_TONE[s.tls.mesh.mode], s.tls.mesh.source ? `PeerAuthentication ${nsOf(s.tls.mesh.source)}/${nameOf(s.tls.mesh.source)}` : 'No mesh-wide PeerAuthentication: Istio’s default'),
      h('div.i-stack', ['STRICT', 'PERMISSIVE', 'DISABLE'].map((m) => { const n = s.posture.filter((p) => p.mode === m).length; return n ? h('i', { class: MODE_TONE[m], style: { flex: String(n) }, title: `${n} ${m}` }) : null; })),
      h('div.i-list', s.posture.length ? s.posture.map((p) => h('div.i-li',
        dot(MODE_TONE[p.mode]), h('span.i-grow.i-ellipsis', p.name),
        h('span.i-small.i-muted', p.from === 'namespace' ? link(api, refOf('PeerAuthentication', p.source), `${nameOf(p.source)}`) : p.from === 'mesh' ? 'mesh-wide' : 'default'),
        chip(p.mode, MODE_TONE[p.mode], MODE_WORDS[p.mode]))) : [h('div.i-li.i-muted.i-small', 'No namespace in the mesh.')]),
      s.posture.some((p) => p.mode !== 'STRICT') ? h('div.i-row', h('button.i-btn.small', { on: { click: () => go(api, 'flow/strict-mtls') } }, svgIcon('lock', 12), 'Make mTLS strict…')) : null));

    // attention
    const top = fs.filter((f) => f.severity !== 'info').slice(0, 5);
    const attention = card('flat', h('div', { style: { padding: '14px 16px 6px' } }, section('Needs attention', routeLink(api, 'page/validation', `All ${fs.length} findings →`, 'i-link accent i-small'))),
      top.length ? h('div', top.map((f) => findingRow(api, f, { compact: true }))) : h('div.i-empty', h('div.i-row', svgIcon('check', 14), h('span.i-empty-title', 'Nothing needs attention')), h('div.i-empty-text', c.info ? `${c.info} note${c.info > 1 ? 's' : ''} on the Validation page.` : 'The validation found nothing in the mesh’s objects.')));

    // recent config changes
    const changes = CONFIG_KINDS.flatMap((k) => arr(snap[k]).filter((o) => !ns || nsOf(o) === ns)).map((o) => ({ o, at: changedAt(o), by: changedBy(o) })).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 8);
    const recent = card('', section('Recent configuration changes', null,
      table([
        { name: 'Object', get: (r) => h('span.i-row', h('span.i-muted.i-small', r.o.kind), link(api, refOf(r.o.kind, r.o, r.o.apiVersion.split('/')[0]), nameOf(r.o))) },
        { name: 'Namespace', get: (r) => h('span.i-mono', nsOf(r.o)) },
        { name: 'By', get: (r) => h('span.i-mono.i-muted', r.by || '—') },
        { name: 'When', cls: 'num', get: (r) => h('span.i-muted', { title: r.at }, ago(r.at)) },
      ], changes, { dense: true, empty: 'No Istio configuration here yet.' })));

    return [strip, h('div.i-grid', h('div.i-c7', dpCard), h('div.i-c5', cpCard), h('div.i-c7', attention), h('div.i-c5', posture), h('div.i-c12', recent))];
  },
});
