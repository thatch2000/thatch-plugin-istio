// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// A service as the mesh treats it: the routes that send requests to it
// (VirtualServices, HTTPRoutes), its DestinationRule (subsets, load
// balancing, outlier detection, TLS), the mTLS and AuthorizationPolicies
// its pods get, and the pods behind it. chain() says it as the stages a
// request to it goes through.

import {
  arr, DOMAIN, emptySelector, fqdn, hostMatches, istioSelector, labelsOf, matches, nameOf, nsOf, obj, protocolOf, refOf, serviceHost, shortHost, visibleFrom,
} from './k8s.js';
import { controlPlane, mtls as mtlsOf, podProxy, workloads as workloadsOf } from './mesh.js';

const running = (p) => !['Succeeded', 'Failed'].includes(obj(p.status).phase) && !(p.metadata && p.metadata.deletionTimestamp);
export const podReady = (p) => arr(obj(p.status).conditions).some((c) => c.type === 'Ready' && c.status === 'True');

// podsOf are a Service's pods: its selector's, running.
export function podsOf(svc, pods) {
  const sel = obj(svc.spec).selector;
  if (!sel || !Object.keys(sel).length) return [];
  return arr(pods).filter((p) => nsOf(p) === nsOf(svc) && running(p) && matches(sel, labelsOf(p)));
}

// vsHosts are a VirtualService's hosts, resolved.
export const vsHosts = (vs) => arr(obj(vs.spec).hosts).map((h) => fqdn(h, nsOf(vs)));
// meshVs says whether a VirtualService applies to sidecars (mesh traffic).
export const meshVs = (vs) => { const g = arr(obj(vs.spec).gateways); return !g.length || g.includes('mesh'); };

// destinations are a route's destinations: [{ host, subset, port, weight }].
export const destinations = (route, ns) => arr(route && route.route).map((d) => ({
  host: fqdn(obj(d.destination).host, ns), subset: obj(d.destination).subset || '', port: obj(obj(d.destination).port).number || null,
  weight: d.weight ?? (arr(route.route).length === 1 ? 100 : 0),
}));

// matchWords says a route's match in a few words.
export function matchWords(route) {
  const ms = arr(route && route.match);
  if (!ms.length) return 'every request';
  return ms.map((m) => {
    const p = [];
    const uri = obj(m.uri);
    if (uri.exact) p.push(`path = ${uri.exact}`);
    if (uri.prefix) p.push(`path ${uri.prefix}*`);
    if (uri.regex) p.push(`path ~ ${uri.regex}`);
    for (const [k, v] of Object.entries(obj(m.headers))) p.push(`${k} ${v.exact !== undefined ? `= ${v.exact}` : v.prefix !== undefined ? `${v.prefix}*` : `~ ${v.regex}`}`);
    if (m.method) p.push(`method ${obj(m.method).exact || obj(m.method).regex}`);
    if (m.port) p.push(`port ${m.port}`);
    if (m.sourceLabels) p.push(`from ${Object.entries(m.sourceLabels).map(([k, v]) => `${k}=${v}`).join(',')}`);
    if (m.sourceNamespace) p.push(`from ns ${m.sourceNamespace}`);
    for (const [k, v] of Object.entries(obj(m.queryParams))) p.push(`?${k}=${v.exact || v.prefix || v.regex || ''}`);
    return p.join(', ') || 'every request';
  }).join(' or ');
}

// extras: a route's timeout, retries, fault, mirror, rewrite, redirect.
export function extras(route) {
  const r = obj(route);
  const out = [];
  if (r.timeout) out.push({ k: 'timeout', v: r.timeout });
  if (r.retries) out.push({ k: 'retries', v: `${r.retries.attempts ?? 2}×${r.retries.perTryTimeout ? ` per ${r.retries.perTryTimeout}` : ''}${r.retries.retryOn ? ` on ${r.retries.retryOn}` : ''}` });
  const f = obj(r.fault);
  if (f.delay) out.push({ k: 'delay', v: `${f.delay.fixedDelay || f.delay.exponentialDelay} for ${pct(f.delay.percentage ?? f.delay.percent)}`, tone: 'warn' });
  if (f.abort) out.push({ k: 'abort', v: `HTTP ${f.abort.httpStatus || f.abort.grpcStatus || '?'} for ${pct(f.abort.percentage ?? f.abort.percent)}`, tone: 'bad' });
  if (r.mirror) out.push({ k: 'mirror', v: `${shortHost(r.mirror.host)}${r.mirrorPercentage ? ` ${r.mirrorPercentage.value}%` : ''}` });
  if (r.rewrite) out.push({ k: 'rewrite', v: [r.rewrite.uri && `path → ${r.rewrite.uri}`, r.rewrite.authority && `host → ${r.rewrite.authority}`].filter(Boolean).join(', ') });
  if (r.redirect) out.push({ k: 'redirect', v: `${r.redirect.redirectCode || 301} → ${r.redirect.authority || ''}${r.redirect.uri || ''}` });
  if (r.directResponse) out.push({ k: 'answers', v: `HTTP ${r.directResponse.status}` });
  return out;
}
const pct = (p) => (p == null ? '100%' : typeof p === 'object' ? `${p.value}%` : `${p}%`);

// drFor is the DestinationRule a client in namespace clientNs gets for a
// host: one in its own namespace, then the service's, then the root
// namespace's; an exact host before a wildcard.
export function drFor(host, drs, { clientNs = '', serviceNs = '', rootNs = 'istio-system' } = {}) {
  const cand = arr(drs).filter((d) => visibleFrom(d, clientNs || serviceNs) && hostMatches(fqdn(obj(d.spec).host, nsOf(d)), host));
  const rank = (d) => (nsOf(d) === clientNs ? 0 : nsOf(d) === serviceNs ? 1 : nsOf(d) === rootNs ? 2 : 3) * 2 + (fqdn(obj(d.spec).host, nsOf(d)) === host ? 0 : 1);
  return cand.sort((a, b) => rank(a) - rank(b))[0] || null;
}

// policyApplies says whether a policy (AuthorizationPolicy,
// RequestAuthentication) applies to a pod: one of the root namespace
// without a selector applies everywhere; one without a selector to its
// namespace; one with a selector to the pods it selects.
export function policyApplies(p, pod, rootNs) {
  const sel = istioSelector(p.spec);
  if (obj(p.spec).targetRef || obj(p.spec).targetRefs) return false;
  if (nsOf(p) === rootNs && (!sel || emptySelector(sel))) return true;
  if (nsOf(p) !== nsOf(pod)) return false;
  return !sel || emptySelector(sel) || matches(sel, labelsOf(pod));
}

// apWords says an AuthorizationPolicy's rules in a few words each.
export function apWords(ap) {
  const s = obj(ap.spec);
  const action = s.action || 'ALLOW';
  const rules = arr(s.rules);
  if (!rules.length) return action === 'ALLOW' ? ['nothing: an ALLOW policy without rules denies every request'] : ['no request (no rules)'];
  return rules.map((r) => {
    const from = arr(r.from).map((f) => {
      const src = obj(f.source);
      const p = [];
      if (src.principals) p.push(`identity ${src.principals.map(principalWords).join(', ')}`);
      if (src.notPrincipals) p.push(`not ${src.notPrincipals.map(principalWords).join(', ')}`);
      if (src.namespaces) p.push(`namespace ${src.namespaces.join(', ')}`);
      if (src.notNamespaces) p.push(`not namespace ${src.notNamespaces.join(', ')}`);
      if (src.ipBlocks) p.push(`IP ${src.ipBlocks.join(', ')}`);
      if (src.remoteIpBlocks) p.push(`client IP ${src.remoteIpBlocks.join(', ')}`);
      if (src.requestPrincipals) p.push(`JWT ${src.requestPrincipals.join(', ')}`);
      return p.join(' and ');
    }).filter(Boolean);
    const to = arr(r.to).map((t) => {
      const op = obj(t.operation);
      const p = [];
      if (op.methods) p.push(op.methods.join('/'));
      if (op.paths) p.push(op.paths.join(', '));
      if (op.notPaths) p.push(`not ${op.notPaths.join(', ')}`);
      if (op.ports) p.push(`port ${op.ports.join(', ')}`);
      if (op.hosts) p.push(`host ${op.hosts.join(', ')}`);
      return p.join(' ');
    }).filter(Boolean);
    const when = arr(r.when).map((w) => `${w.key} ${w.values ? `in ${w.values.join(', ')}` : `not in ${arr(w.notValues).join(', ')}`}`);
    return `${from.length ? `from ${from.join(' or ')}` : 'from anyone'}${to.length ? ` to ${to.join(' or ')}` : ''}${when.length ? ` when ${when.join(' and ')}` : ''}`;
  });
}

// principalWords says a SPIFFE identity short: cluster.local/ns/a/sa/b → a/b.
export const principalWords = (p) => {
  const m = /^([^/]+)\/ns\/([^/]+)\/sa\/([^/]+)$/.exec(String(p));
  return m ? `${m[2]}/${m[3]}${m[1] !== 'cluster.local' && m[1] !== '*' ? ` (${m[1]})` : ''}` : String(p);
};

// ------------------------------------------------------------ services --

// services: each Service with what the mesh does with it.
export function services(snap, cp = controlPlane(snap)) {
  const ws = workloadsOf(snap, cp);
  const tls = mtlsOf(snap, cp);
  const vss = arr(snap.virtualservices);
  const routes = arr(snap.httproutes);
  return arr(snap.services).filter((s) => nameOf(s) !== 'kubernetes').map((svc) => {
    const host = serviceHost(svc);
    const ns = nsOf(svc);
    const pods = podsOf(svc, snap.pods);
    const backing = ws.filter((w) => w.namespace === ns && w.pods.some((p) => pods.includes(p.pod)));
    const meshVss = vss.filter((v) => meshVs(v) && visibleFrom(v, ns) && vsHosts(v).some((h) => hostMatches(h, host)));
    const gwVss = vss.filter((v) => !meshVs(v) && arr(obj(v.spec).http).some((r) => destinations(r, nsOf(v)).some((d) => d.host === host)));
    const meshRoutes = routes.filter((r) => arr(obj(r.spec).parentRefs).some((p) => p.kind === 'Service' && p.name === nameOf(svc) && (p.namespace || nsOf(r)) === ns));
    const gwRoutes = routes.filter((r) => !meshRoutes.includes(r) && arr(obj(r.spec).rules).some((ru) => arr(ru.backendRefs).some((b) => (!b.kind || b.kind === 'Service') && b.name === nameOf(svc) && (b.namespace || nsOf(r)) === ns)));
    const dr = drFor(host, snap.destinationrules, { serviceNs: ns, rootNs: cp.rootNamespace });
    const otherDrs = arr(snap.destinationrules).filter((d) => d !== dr && hostMatches(fqdn(obj(d.spec).host, nsOf(d)), host));
    const proxied = pods.filter((p) => podProxy(p).kind === 'sidecar');
    const aps = arr(snap.authorizationpolicies).filter((a) => pods.some((p) => policyApplies(a, p, cp.rootNamespace)));
    const ras = arr(snap.requestauthentications).filter((a) => pods.some((p) => policyApplies(a, p, cp.rootNamespace)));
    const modes = [...new Set(pods.map((p) => tls.forPod(p).mode))];
    const versions = [...new Set(pods.map((p) => labelsOf(p).version).filter(Boolean))].sort();
    return {
      svc, host, name: nameOf(svc), namespace: ns, pods, proxied, backing, versions,
      ports: arr(obj(svc.spec).ports).map((p) => ({ ...p, proto: protocolOf(p) })),
      vs: meshVss, gatewayVs: gwVss, meshRoutes, gatewayRoutes: gwRoutes, dr, otherDrs, aps, ras,
      mtls: pods.length ? tls.forPod(pods[0]) : tls.nsMode(ns), mtlsModes: modes,
      inMesh: proxied.length > 0 || backing.some((w) => w.mode === 'ambient'),
    };
  }).sort((a, b) => (b.inMesh - a.inMesh) || a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
}

// subsetPods are the pods of a DestinationRule's subset.
export const subsetPods = (subset, pods) => pods.filter((p) => matches(obj(subset.labels), labelsOf(p)));

// ------------------------------------------------------------ the chain --

// chain says what happens to a request to a service, from a client's
// sidecar to its pods: [{ id, title, tone, lines: [{ text, tone, sub }],
// objects: [ref] }].
export function chain(s, snap, cp = controlPlane(snap)) {
  const st = [];
  const ns = s.namespace;
  // 1. Routing
  const r = { id: 'route', title: 'Routing', tone: 'off', lines: [], objects: [] };
  if (s.vs.length) {
    const vs = s.vs.slice().sort((a, b) => String(a.metadata.creationTimestamp).localeCompare(String(b.metadata.creationTimestamp)))[0];
    r.objects.push(refOf('VirtualService', vs));
    r.tone = 'good';
    r.lines.push({ text: `VirtualService ${nameOf(vs)}${nsOf(vs) !== ns ? ` (${nsOf(vs)})` : ''} decides where it goes:` });
    for (const route of arr(obj(vs.spec).http)) {
      const ds = destinations(route, nsOf(vs));
      const to = ds.map((d) => `${d.host === s.host ? '' : shortHost(d.host)}${d.subset ? `${d.host === s.host ? '' : ' '}subset ${d.subset}` : d.host === s.host ? 'all pods' : ''}${ds.length > 1 ? ` ${d.weight}%` : ''}`).join(' · ');
      const ex = extras(route);
      r.lines.push({ text: `${matchWords(route)} → ${to || ex.map((e) => e.v).join(', ') || '—'}`, sub: ex.filter((e) => !(route.redirect || route.directResponse) || e.k !== 'redirect').map((e) => `${e.k} ${e.v}`).join(' · '), tone: ex.some((e) => e.tone === 'bad') ? 'bad' : ex.some((e) => e.tone === 'warn') ? 'warn' : '' });
      if (ex.some((e) => e.tone)) r.tone = 'warn';
    }
    if (arr(obj(vs.spec).tcp).length) r.lines.push({ text: `TCP: ${arr(vs.spec.tcp).map((t) => destinations(t, nsOf(vs)).map((d) => `${shortHost(d.host)}${d.subset ? `/${d.subset}` : ''}`).join(', ')).join('; ')}` });
    if (s.vs.length > 1) { r.lines.push({ text: `${s.vs.length - 1} more VirtualService${s.vs.length > 2 ? 's' : ''} name this host: only the oldest counts.`, tone: 'warn' }); r.tone = 'warn'; s.vs.slice(1).forEach((v) => r.objects.push(refOf('VirtualService', v))); }
  } else if (s.meshRoutes.length) {
    const hr = s.meshRoutes[0];
    r.objects.push(refOf('HTTPRoute', hr));
    r.tone = 'good';
    r.lines.push({ text: `HTTPRoute ${nameOf(hr)} (Gateway API, for the mesh) decides where it goes:` });
    for (const rule of arr(obj(hr.spec).rules)) {
      const bs = arr(rule.backendRefs);
      const tot = bs.reduce((a, b) => a + (b.weight ?? 1), 0) || 1;
      r.lines.push({ text: `${arr(rule.matches).map((m) => (m.path ? `path ${m.path.value}${m.path.type === 'PathPrefix' ? '*' : ''}` : 'every request')).join(' or ') || 'every request'} → ${bs.map((b) => `${b.name}${bs.length > 1 ? ` ${Math.round(((b.weight ?? 1) / tot) * 100)}%` : ''}`).join(' · ')}`, sub: rule.timeouts ? `timeout ${rule.timeouts.request || ''}` : '' });
    }
  } else {
    r.lines.push({ text: 'No route of its own: every request goes to any of its pods, round robin by least requests.' });
  }
  st.push(r);

  // 2. Destination policy
  const d = { id: 'policy', title: 'Destination rule', tone: 'off', lines: [], objects: [] };
  if (s.dr) {
    const tp = obj(s.dr.spec.trafficPolicy);
    d.objects.push(refOf('DestinationRule', s.dr));
    d.tone = 'good';
    d.lines.push({ text: `DestinationRule ${nameOf(s.dr)}${nsOf(s.dr) !== ns ? ` (${nsOf(s.dr)})` : ''}` });
    const lb = obj(tp.loadBalancer);
    if (lb.simple || lb.consistentHash) d.lines.push({ text: `load balancing ${lb.simple || `consistent hash on ${Object.keys(lb.consistentHash).join(', ')}`}` });
    const od = obj(tp.outlierDetection);
    if (Object.keys(od).length) d.lines.push({ text: `ejects a pod after ${od.consecutive5xxErrors ?? od.consecutiveErrors ?? 5} errors in a row, for ${od.baseEjectionTime || '30s'}`, sub: od.interval ? `checked every ${od.interval}, at most ${od.maxEjectionPercent ?? 10}% out` : '' });
    const cp_ = obj(tp.connectionPool);
    if (Object.keys(cp_).length) d.lines.push({ text: `connection pool: ${[cp_.tcp && cp_.tcp.maxConnections && `${cp_.tcp.maxConnections} connections`, cp_.http && cp_.http.http1MaxPendingRequests && `${cp_.http.http1MaxPendingRequests} pending`, cp_.http && cp_.http.maxRequestsPerConnection && `${cp_.http.maxRequestsPerConnection} per connection`].filter(Boolean).join(', ') || 'set'}` });
    for (const sub of arr(s.dr.spec.subsets)) {
      const n = subsetPods(sub, s.pods).length;
      d.lines.push({ text: `subset ${sub.name}: ${Object.entries(obj(sub.labels)).map(([k, v]) => `${k}=${v}`).join(', ') || 'all pods'}`, sub: `${n} pod${n === 1 ? '' : 's'}`, tone: n ? '' : 'warn' });
      if (!n) d.tone = 'warn';
    }
  } else {
    d.lines.push({ text: 'None: Istio’s defaults (least requests, no outlier detection, mTLS where the pod has a proxy).' });
  }
  st.push(d);

  // 3. Transport (mTLS)
  const t = { id: 'mtls', title: 'mTLS', tone: 'off', lines: [], objects: [] };
  const clientTls = s.dr && obj(obj(s.dr.spec.trafficPolicy).tls).mode;
  const server = s.mtls;
  if (server.source) t.objects.push(refOf('PeerAuthentication', server.source));
  const serverProxied = s.proxied.length > 0;
  if (!serverProxied && !s.backing.some((w) => w.mode === 'ambient')) {
    t.lines.push({ text: 'Its pods have no proxy: plain text, whatever the client.' });
    t.tone = s.pods.length ? 'warn' : 'off';
  } else {
    const client = clientTls || 'ISTIO_MUTUAL (auto)';
    t.lines.push({ text: `client’s sidecar: ${client}` });
    t.lines.push({ text: `its pods take ${server.mode}`, sub: server.source ? `from PeerAuthentication ${nsOf(server.source)}/${nameOf(server.source)}${server.from === 'mesh' ? ' (mesh-wide)' : ''}` : 'by default' });
    if (clientTls === 'DISABLE' && server.mode === 'STRICT') {
      t.lines.push({ text: 'Refused: the DestinationRule turns mTLS off, but the pods require it. Requests fail with 503 (connection reset).', tone: 'bad' });
      t.tone = 'bad';
    } else if (server.mode === 'STRICT') {
      t.lines.push({ text: 'Only clients with a proxy get through; others get their connection reset.' });
      t.tone = 'good';
    } else if (server.mode === 'PERMISSIVE') {
      t.lines.push({ text: 'Clients with a proxy use mTLS; clients without one get in with plain text.' });
      t.tone = 'warn';
    } else {
      t.lines.push({ text: 'mTLS is off for its pods: plain text.', tone: 'warn' });
      t.tone = 'warn';
    }
    for (const [port, m] of Object.entries(server.ports || {})) t.lines.push({ text: `port ${port}: ${m}` });
  }
  st.push(t);

  // 4. Authorization
  const a = { id: 'authz', title: 'Authorization', tone: 'off', lines: [], objects: [] };
  if (!serverProxied) {
    a.lines.push({ text: 'Nothing checks it: its pods have no proxy to enforce a policy.' });
    if (s.aps.length) { a.tone = 'warn'; a.lines.push({ text: `${s.aps.length} AuthorizationPolicy${s.aps.length > 1 ? 's' : ''} would apply, but are not enforced.`, tone: 'warn' }); }
  } else {
    const by = (act) => s.aps.filter((p) => (obj(p.spec).action || 'ALLOW') === act);
    for (const act of ['CUSTOM', 'DENY', 'ALLOW', 'AUDIT']) {
      for (const p of by(act)) {
        a.objects.push(refOf('AuthorizationPolicy', p));
        const dry = (p.metadata.annotations || {})['istio.io/dry-run'] === 'true';
        a.lines.push({ text: `${act}${dry ? ' (dry run)' : ''} · ${nameOf(p)}${nsOf(p) !== ns ? ` (${nsOf(p)})` : ''}`, sub: apWords(p).join('; '), tone: act === 'DENY' ? 'bad' : '' });
      }
    }
    const allows = by('ALLOW').filter((p) => (p.metadata.annotations || {})['istio.io/dry-run'] !== 'true');
    if (allows.length) { a.lines.push({ text: 'A request that matches none of the ALLOW rules is denied (403, RBAC: access denied).' }); a.tone = 'good'; } else if (by('DENY').length) { a.lines.push({ text: 'Everything the DENY rules do not match is allowed.' }); a.tone = 'good'; } else { a.lines.push({ text: 'No policy: every client in the mesh may call it.' }); a.tone = 'warn'; }
    if (s.ras.length) {
      for (const r_ of s.ras) a.objects.push(refOf('RequestAuthentication', r_));
      const requires = s.aps.some((p) => JSON.stringify(p.spec || {}).includes('requestPrincipals'));
      a.lines.push({ text: `JWTs are checked (${s.ras.map(nameOf).join(', ')})${requires ? ' and required by a policy' : ', but a request without one still gets through: no policy requires requestPrincipals'}.`, tone: requires ? '' : 'warn' });
    }
  }
  st.push(a);

  // 5. Endpoints
  const e = { id: 'pods', title: 'Pods', tone: s.pods.length ? 'good' : 'bad', lines: [], objects: [] };
  if (!s.pods.length) e.lines.push({ text: obj(s.svc.spec).selector ? 'No pod matches its selector: requests get 503 (no healthy upstream).' : 'It has no selector: its endpoints are kept by hand or by a controller.', tone: obj(s.svc.spec).selector ? 'bad' : '' });
  const groups = new Map();
  for (const p of s.pods) {
    const v = labelsOf(p).version || '';
    if (!groups.has(v)) groups.set(v, []);
    groups.get(v).push(p);
  }
  for (const [v, ps] of groups) {
    const ready = ps.filter(podReady).length;
    const px = ps.filter((p) => podProxy(p).kind === 'sidecar').length;
    e.lines.push({ text: `${v ? `version ${v}: ` : ''}${ready}/${ps.length} ready`, sub: `${px === ps.length ? 'all with a proxy' : px ? `${px} with a proxy` : 'no proxy'}${ps.length <= 4 ? ` · ${ps.map(nameOf).join(', ')}` : ''}`, tone: ready < ps.length ? 'warn' : '' });
    if (ready < ps.length && e.tone === 'good') e.tone = 'warn';
  }
  for (const w of s.backing) if (['Deployment', 'StatefulSet', 'DaemonSet'].includes(w.kind)) e.objects.push({ group: 'apps', kind: w.kind, namespace: w.namespace, name: w.name });
  st.push(e);
  return st;
}

// chainWords is the chain in one line each, for a text that can be copied.
export const chainWords = (stages) => stages.map((s) => `${s.title}: ${s.lines.map((l) => l.text).join(' ')}`).join('\n');

export { DOMAIN };
