// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// The mesh as the person who runs it sees it, worked out of a snapshot of
// the cluster's objects (load.js): the control plane (istiod revisions,
// tags, ztunnel), which namespaces are in the mesh and how (sidecar,
// ambient, which revision), the workloads with and without a proxy, and
// the mTLS each workload gets. Pure functions: data in, data out.

import { annsOf, arr, imageTag, labelsOf, matches, nameOf, nsOf, obj, versionOf } from './k8s.js';

// ------------------------------------------------------------ control plane --

const isIstiod = (d) => labelsOf(d).app === 'istiod' || labelsOf(d).istio === 'pilot'
  || arr(d.spec && d.spec.template && d.spec.template.spec && d.spec.template.spec.containers).some((c) => c.name === 'discovery' && /pilot/.test(c.image || ''));

// controlPlane: istiod's revisions, the tags that point at them, ztunnel,
// istio-cni and the gateways' deployments.
export function controlPlane(snap) {
  const deps = arr(snap.deployments);
  const revisions = deps.filter(isIstiod).map((d) => {
    const c = arr(d.spec.template.spec.containers).find((x) => x.name === 'discovery') || arr(d.spec.template.spec.containers)[0] || {};
    const st = obj(d.status);
    const replicas = d.spec.replicas ?? 1;
    const ready = st.readyReplicas || 0;
    return {
      name: labelsOf(d)['istio.io/rev'] || 'default',
      namespace: nsOf(d), deployment: nameOf(d), image: c.image || '', version: versionOf(c.image), tag: imageTag(c.image),
      replicas, ready, updated: st.updatedReplicas || 0,
      tone: replicas === 0 ? 'off' : ready >= replicas ? 'good' : ready > 0 ? 'warn' : 'bad',
      object: d, tags: [],
    };
  }).sort((a, b) => (a.name === 'default' ? -1 : b.name === 'default' ? 1 : a.name.localeCompare(b.name)));
  const byRev = new Map(revisions.map((r) => [r.name, r]));
  // Tags are MutatingWebhookConfigurations labelled istio.io/tag, which
  // name the revision they point at.
  const tags = new Map();
  for (const w of arr(snap.webhooks)) {
    const l = labelsOf(w);
    if (!l['istio.io/tag']) continue;
    const rev = l['istio.io/rev'] || 'default';
    tags.set(l['istio.io/tag'], rev);
    if (byRev.has(rev)) byRev.get(rev).tags.push(l['istio.io/tag']);
  }
  const ds = arr(snap.daemonsets);
  const dsInfo = (pred) => {
    const d = ds.find(pred);
    if (!d) return null;
    const c = arr(d.spec.template.spec.containers)[0] || {};
    const st = obj(d.status);
    return { namespace: nsOf(d), name: nameOf(d), version: versionOf(c.image), desired: st.desiredNumberScheduled || 0, ready: st.numberReady || 0, object: d };
  };
  const ztunnel = dsInfo((d) => labelsOf(d).app === 'ztunnel' || nameOf(d) === 'ztunnel');
  const cni = dsInfo((d) => labelsOf(d)['k8s-app'] === 'istio-cni-node' || nameOf(d) === 'istio-cni-node');
  const gateways = deps.filter((d) => /gateway/.test(labelsOf(d).istio || '') || labelsOf(d)['gateway.istio.io/managed']).map((d) => ({
    namespace: nsOf(d), name: nameOf(d), ready: obj(d.status).readyReplicas || 0, replicas: d.spec.replicas ?? 1,
    labels: obj(d.spec.template.metadata && d.spec.template.metadata.labels), object: d,
    waypoint: labelsOf(d)['gateway.istio.io/managed'] === 'istio.io-mesh-controller' || /waypoint/.test(nameOf(d)),
  }));
  const mc = obj(snap.meshConfig);
  const def = revisions.find((r) => r.name === (tags.get('default') || 'default')) || revisions[0] || null;
  const tone = !revisions.length ? 'bad' : revisions.some((r) => r.tone === 'bad') ? 'bad' : revisions.some((r) => r.tone === 'warn') ? 'warn' : 'good';
  return {
    revisions, tags, ztunnel, cni, gateways, defaultRevision: def ? def.name : 'default', tone,
    rootNamespace: mc.rootNamespace || (def && def.namespace) || 'istio-system',
    trustDomain: mc.trustDomain || 'cluster.local',
    trustDomainAliases: arr(mc.trustDomainAliases),
    outboundPolicy: mc.outboundTrafficPolicy || 'ALLOW_ANY',
    version: def ? def.version : '',
    // revisionOf resolves a revision or tag to a revision, or null.
    revisionOf: (x) => byRev.get(x) || byRev.get(tags.get(x)) || null,
  };
}

// ------------------------------------------------------------ namespaces --

// namespaceMode: how a namespace is in the mesh, from its labels.
//   mode: sidecar | ambient | off (explicitly out) | none (no label)
export function namespaceMode(ns, cp) {
  const l = labelsOf(ns);
  const inj = l['istio-injection'];
  const rev = l['istio.io/rev'];
  const amb = l['istio.io/dataplane-mode'];
  const out = { mode: 'none', revision: '', label: '', conflict: false, waypoint: l['istio.io/use-waypoint'] || '', unknownRevision: false };
  if (inj && rev) out.conflict = true;
  if (amb === 'ambient') {
    out.mode = 'ambient';
    out.label = 'istio.io/dataplane-mode=ambient';
    if (inj === 'enabled' || rev) out.conflict = true;
    return out;
  }
  if (inj === 'enabled') {
    out.mode = 'sidecar';
    out.revision = cp ? cp.defaultRevision : 'default';
    out.label = 'istio-injection=enabled';
  } else if (inj === 'disabled') {
    out.mode = 'off';
    out.label = 'istio-injection=disabled';
  } else if (rev) {
    out.mode = 'sidecar';
    const r = cp ? cp.revisionOf(rev) : null;
    out.revision = r ? r.name : rev;
    out.tag = r && r.name !== rev ? rev : '';
    out.unknownRevision = !!cp && !r;
    out.label = `istio.io/rev=${rev}`;
  }
  return out;
}

export const inMesh = (m) => m.mode === 'sidecar' || m.mode === 'ambient';

// ------------------------------------------------------------ pods --

const done = (p) => ['Succeeded', 'Failed'].includes(obj(p.status).phase);

// podProxy: the proxy a pod has. kind: sidecar | ambient | none; a
// native sidecar is an init container with restartPolicy Always.
export function podProxy(pod) {
  const spec = obj(pod.spec);
  const a = annsOf(pod);
  const init = arr(spec.initContainers).find((c) => c.name === 'istio-proxy');
  const ctr = arr(spec.containers).find((c) => c.name === 'istio-proxy');
  const c = ctr || init;
  if (c) {
    let status = {};
    try { status = JSON.parse(a['sidecar.istio.io/status'] || '{}'); } catch { status = {}; }
    const cs = [...arr(obj(pod.status).containerStatuses), ...arr(obj(pod.status).initContainerStatuses)].find((x) => x.name === 'istio-proxy');
    return {
      kind: 'sidecar', native: !ctr, image: c.image || '', version: versionOf(c.image),
      revision: status.revision || labelsOf(pod)['istio.io/rev'] || a['istio.io/rev'] || 'default',
      ready: !!(cs && cs.ready), restarts: cs ? cs.restartCount || 0 : 0,
    };
  }
  if (a['ambient.istio.io/redirection'] === 'enabled') return { kind: 'ambient', version: '', revision: '', ready: true, restarts: 0 };
  return { kind: 'none', version: '', revision: '', ready: false, restarts: 0 };
}

// ownerOf is a pod's workload: { kind, name }; a ReplicaSet's pod belongs
// to its Deployment.
export function ownerOf(pod, replicasets) {
  const o = arr(pod.metadata && pod.metadata.ownerReferences).find((x) => x.controller) || arr(pod.metadata && pod.metadata.ownerReferences)[0];
  if (!o) return { kind: 'Pod', name: nameOf(pod) };
  if (o.kind === 'ReplicaSet') {
    const rs = arr(replicasets).find((r) => nameOf(r) === o.name && nsOf(r) === nsOf(pod));
    const ro = rs && arr(rs.metadata.ownerReferences).find((x) => x.kind === 'Deployment');
    if (ro) return { kind: 'Deployment', name: ro.name };
    const hash = labelsOf(pod)['pod-template-hash'];
    if (hash && o.name.endsWith(`-${hash}`)) return { kind: 'Deployment', name: o.name.slice(0, -hash.length - 1) };
    return { kind: 'ReplicaSet', name: o.name };
  }
  if (o.kind === 'Job') {
    const hint = o.name.replace(/-\d{8,}$/, '');
    if (hint !== o.name) return { kind: 'CronJob', name: hint };
  }
  return { kind: o.kind, name: o.name };
}

// wantsProxy says whether a pod should have a sidecar, by its
// namespace's mode and its own label (sidecar.istio.io/inject).
export function wantsProxy(pod, nsm) {
  const l = labelsOf(pod)['sidecar.istio.io/inject'] ?? annsOf(pod)['sidecar.istio.io/inject'];
  if (obj(pod.spec).hostNetwork) return false;
  if (l === 'false') return false;
  if (l === 'true') return true;
  return !!nsm && nsm.mode === 'sidecar';
}

// ------------------------------------------------------------ workloads --

const CONTROLLERS = ['Deployment', 'StatefulSet', 'DaemonSet'];

// workloads groups the running pods by their workload, with what each
// pod's proxy is: [{ kind, namespace, name, pods, proxied, ambient,
// wanted, missing, outdated, versions, serviceAccount, labels, object }].
export function workloads(snap, cp = controlPlane(snap)) {
  const nsm = new Map(arr(snap.namespaces).map((n) => [nameOf(n), namespaceMode(n, cp)]));
  const ctl = new Map();
  for (const k of CONTROLLERS) for (const o of arr(snap[k.toLowerCase() + 's'])) ctl.set(`${k}/${nsOf(o)}/${nameOf(o)}`, o);
  const by = new Map();
  for (const p of arr(snap.pods)) {
    if (done(p) || (p.metadata && p.metadata.deletionTimestamp)) continue;
    const ow = ownerOf(p, snap.replicasets);
    const key = `${ow.kind}/${nsOf(p)}/${ow.name}`;
    if (!by.has(key)) {
      const m = nsm.get(nsOf(p)) || { mode: 'none' };
      by.set(key, {
        key, kind: ow.kind, namespace: nsOf(p), name: ow.name, object: ctl.get(key) || null, mode: m.mode, revision: m.revision,
        pods: [], proxied: 0, ambient: 0, wanted: 0, missing: [], outdated: [], versions: new Set(),
        serviceAccount: obj(p.spec).serviceAccountName || 'default', labels: { ...labelsOf(p) },
      });
    }
    const w = by.get(key);
    const px = podProxy(p);
    const m = nsm.get(nsOf(p));
    const wants = wantsProxy(p, m);
    w.pods.push({ pod: p, proxy: px, wants });
    if (px.kind === 'sidecar') {
      w.proxied++;
      w.versions.add(px.version);
      const rev = cp.revisionOf(px.revision);
      if (rev && px.version && rev.version && px.version !== rev.version) w.outdated.push({ pod: p, proxy: px, want: rev.version, revision: rev.name });
      if (!rev && cp.revisions.length) w.outdated.push({ pod: p, proxy: px, want: cp.version, revision: px.revision, gone: true });
    } else if (px.kind === 'ambient' || (m && m.mode === 'ambient')) w.ambient++;
    if (wants) { w.wanted++; if (px.kind !== 'sidecar') w.missing.push(p); }
    // the labels all its pods share
    for (const [k, v] of Object.entries(w.labels)) if (labelsOf(p)[k] !== v) delete w.labels[k];
  }
  return [...by.values()].map((w) => ({ ...w, versions: [...w.versions].filter(Boolean).sort() }))
    .sort((a, b) => a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
}

// workloadTone: how a workload stands in the mesh.
export function workloadState(w) {
  if (w.missing.length) return { tone: 'warn', label: `${w.missing.length} without proxy`, text: 'Its namespace is in the mesh, but these pods started before it was, or opted out: restart them to get a proxy.' };
  if (w.outdated.length) return { tone: 'warn', label: 'old proxy', text: `${w.outdated.length} of its pods run a proxy older than their istiod (${w.outdated[0].proxy.version} → ${w.outdated[0].want}): restart them.` };
  if (w.proxied) return { tone: 'good', label: w.proxied === w.pods.length ? 'in the mesh' : `${w.proxied}/${w.pods.length} proxied`, text: '' };
  if (w.ambient) return { tone: 'good', label: 'ambient', text: 'ztunnel carries its traffic.' };
  return { tone: 'off', label: 'no proxy', text: '' };
}

// ------------------------------------------------------------ mTLS --

const MODES = ['STRICT', 'PERMISSIVE', 'DISABLE'];
const modeOf = (pa) => {
  const m = obj(obj(pa.spec).mtls).mode;
  return MODES.includes(m) ? m : 'UNSET';
};
const older = (a, b) => String(a.metadata.creationTimestamp || '').localeCompare(String(b.metadata.creationTimestamp || '')) || nameOf(a).localeCompare(nameOf(b));

// mtls: the PeerAuthentications in effect, mesh-wide, per namespace and
// per workload, as Istio picks them: the workload's (the oldest whose
// selector matches) over its namespace's (the oldest without one) over
// the root namespace's; UNSET takes its parent's; PERMISSIVE when none.
export function mtls(snap, cp = controlPlane(snap)) {
  const pas = arr(snap.peerauthentications).slice().sort(older);
  const noSel = (p) => !p.spec || !p.spec.selector || !Object.keys(obj(p.spec.selector.matchLabels)).length;
  const meshPa = pas.find((p) => nsOf(p) === cp.rootNamespace && noSel(p)) || null;
  const meshMode = meshPa && modeOf(meshPa) !== 'UNSET' ? modeOf(meshPa) : 'PERMISSIVE';
  const nsPa = new Map();
  for (const p of pas) if (noSel(p) && nsOf(p) !== cp.rootNamespace && !nsPa.has(nsOf(p))) nsPa.set(nsOf(p), p);
  const nsMode = (ns) => {
    const p = nsPa.get(ns);
    if (p && modeOf(p) !== 'UNSET') return { mode: modeOf(p), source: p, from: 'namespace' };
    if (ns === cp.rootNamespace && meshPa) return { mode: meshMode, source: meshPa, from: 'mesh' };
    return { mode: meshMode, source: meshPa, from: meshPa ? 'mesh' : 'default' };
  };
  // forPod: the mode a pod's inbound gets, with the policy it comes from
  // and its ports that differ.
  const forPod = (pod) => {
    const base = nsMode(nsOf(pod));
    const wp = pas.find((p) => nsOf(p) === nsOf(pod) && !noSel(p) && matches(p.spec.selector, labelsOf(pod)));
    if (!wp) return { ...base, ports: {} };
    const m = modeOf(wp);
    const ports = {};
    for (const [port, v] of Object.entries(obj(wp.spec.portLevelMtls))) if (MODES.includes(obj(v).mode)) ports[port] = v.mode;
    return { mode: m === 'UNSET' ? base.mode : m, source: wp, from: 'workload', ports, parent: base };
  };
  return { mesh: { mode: meshMode, source: meshPa }, nsMode, forPod, policies: pas };
}

// ------------------------------------------------------------ summary --

// summary: what the overview shows of a snapshot, for the namespace ns ('' for all).
export function summary(snap, ns = '') {
  const cp = controlPlane(snap);
  const ws = workloads(snap, cp).filter((w) => !ns || w.namespace === ns);
  const nss = arr(snap.namespaces).filter((n) => !ns || nameOf(n) === ns).map((n) => ({ name: nameOf(n), object: n, ...namespaceMode(n, cp) }));
  const tls = mtls(snap, cp);
  const proxies = ws.flatMap((w) => w.pods.filter((p) => p.proxy.kind === 'sidecar'));
  const byVersion = new Map();
  for (const p of proxies) byVersion.set(p.proxy.version || '?', (byVersion.get(p.proxy.version || '?') || 0) + 1);
  const meshNs = nss.filter(inMesh);
  const posture = meshNs.map((n) => ({ name: n.name, mode: n.mode, ...tls.nsMode(n.name) }));
  return {
    cp, workloads: ws, namespaces: nss, meshNamespaces: meshNs, tls, posture,
    proxies: proxies.length,
    pods: ws.reduce((a, w) => a + w.pods.length, 0),
    inMeshPods: ws.filter((w) => w.mode === 'sidecar' || w.mode === 'ambient').reduce((a, w) => a + w.pods.length, 0),
    missing: ws.flatMap((w) => w.missing.map((p) => ({ w, pod: p }))),
    outdated: ws.flatMap((w) => w.outdated.map((o) => ({ w, ...o }))),
    versions: [...byVersion.entries()].sort((a, b) => b[1] - a[1]),
  };
}
