// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// Small things of Kubernetes and Istio that the rest reads objects with:
// selectors, hosts, references to objects, ages. Pure functions, no I/O.

export const arr = (v) => (Array.isArray(v) ? v : []);
export const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
export const labelsOf = (o) => obj(o && o.metadata && o.metadata.labels);
export const annsOf = (o) => obj(o && o.metadata && o.metadata.annotations);
export const nsOf = (o) => (o && o.metadata && o.metadata.namespace) || '';
export const nameOf = (o) => (o && o.metadata && o.metadata.name) || '';
export const keyOf = (o) => `${nsOf(o)}/${nameOf(o)}`;

// matches says whether labels hold a selector's matchLabels (a map) and
// matchExpressions. An empty or missing selector matches everything.
export function matches(selector, labels) {
  const s = obj(selector);
  const l = obj(labels);
  const ml = s.matchLabels ? obj(s.matchLabels) : (s.matchExpressions ? {} : s);
  for (const [k, v] of Object.entries(ml)) if (l[k] !== v) return false;
  for (const e of arr(s.matchExpressions)) {
    const has = Object.prototype.hasOwnProperty.call(l, e.key);
    const vs = arr(e.values);
    if (e.operator === 'In' && !(has && vs.includes(l[e.key]))) return false;
    if (e.operator === 'NotIn' && has && vs.includes(l[e.key])) return false;
    if (e.operator === 'Exists' && !has) return false;
    if (e.operator === 'DoesNotExist' && has) return false;
  }
  return true;
}

// emptySelector says whether a selector selects everything.
export const emptySelector = (s) => !s || (Object.keys(obj(s.matchLabels)).length === 0 && arr(s.matchExpressions).length === 0 && !Object.keys(obj(s)).some((k) => k !== 'matchLabels' && k !== 'matchExpressions'));

// Istio's selectors: workloadSelector { labels } (Sidecar), selector
// { matchLabels } (policies).
export const istioSelector = (spec) => {
  const s = obj(spec);
  if (s.workloadSelector) return { matchLabels: obj(s.workloadSelector.labels) };
  if (s.selector) return s.selector.matchLabels ? s.selector : { matchLabels: obj(s.selector) };
  return null;
};

export const DOMAIN = 'cluster.local';

// fqdn is a host as Istio resolves it in a rule of namespace ns: a short
// name gets the rule's namespace and the cluster's domain.
export function fqdn(host, ns, domain = DOMAIN) {
  const h = String(host || '').trim();
  if (!h || h === '*' || h.startsWith('*.') || h.includes('.')) return h;
  return `${h}.${ns}.svc.${domain}`;
}

// serviceHost is a Service's host name.
export const serviceHost = (svc, domain = DOMAIN) => `${nameOf(svc)}.${nsOf(svc)}.svc.${domain}`;

// hostMatches says whether a pattern host (* and *.x allowed) takes a
// host.
export function hostMatches(pattern, host) {
  if (!pattern || !host) return false;
  if (pattern === '*' || pattern === host) return true;
  if (pattern.startsWith('*.')) return host.endsWith(pattern.slice(1)) || host === pattern.slice(2);
  if (host.startsWith('*.')) return pattern.endsWith(host.slice(1));
  return false;
}

// shortHost is a service's host short: reviews.bookinfo.svc.cluster.local
// → reviews.bookinfo.
export const shortHost = (h) => String(h || '').replace(/\.svc\.cluster\.local$/, '');

// visibleFrom says whether an Istio object's exportTo makes it visible in
// namespace ns: * (the default), . (its own), ~ (none), or names.
export function visibleFrom(o, ns) {
  const to = arr(o && o.spec && o.spec.exportTo);
  if (!to.length) return true;
  return to.some((x) => x === '*' || (x === '.' && nsOf(o) === ns) || x === ns);
}

// ref is a link to an object, for findings and views: { group, kind,
// namespace, name }.
export const ref = (o, group, kind) => ({ group: group ?? groupOf(o), kind: kind || (o && o.kind) || '', namespace: nsOf(o), name: nameOf(o) });

export function groupOf(o) {
  const av = String((o && o.apiVersion) || '');
  return av.includes('/') ? av.split('/')[0] : '';
}

export const GROUP = {
  VirtualService: 'networking.istio.io', DestinationRule: 'networking.istio.io', Gateway: 'networking.istio.io',
  ServiceEntry: 'networking.istio.io', Sidecar: 'networking.istio.io', EnvoyFilter: 'networking.istio.io', WorkloadEntry: 'networking.istio.io',
  PeerAuthentication: 'security.istio.io', AuthorizationPolicy: 'security.istio.io', RequestAuthentication: 'security.istio.io',
  Telemetry: 'telemetry.istio.io', HTTPRoute: 'gateway.networking.k8s.io', GRPCRoute: 'gateway.networking.k8s.io',
  Deployment: 'apps', StatefulSet: 'apps', DaemonSet: 'apps', ReplicaSet: 'apps',
  Pod: '', Service: '', Namespace: '', ServiceAccount: '',
};

// refOf is a link to an object of a known kind.
export const refOf = (kind, o, group) => ({ group: group ?? GROUP[kind] ?? groupOf(o), kind, namespace: kind === 'Namespace' ? '' : nsOf(o), name: nameOf(o) });

// changedAt is when an object was last written: the newest time of its
// managed fields, else its creation.
export function changedAt(o) {
  const ts = arr(o && o.metadata && o.metadata.managedFields).map((f) => f.time).filter(Boolean).sort();
  return ts[ts.length - 1] || (o && o.metadata && o.metadata.creationTimestamp) || '';
}

// changedBy is the manager of the newest write.
export function changedBy(o) {
  const fs = arr(o && o.metadata && o.metadata.managedFields).filter((f) => f.time).sort((a, b) => (a.time < b.time ? 1 : -1));
  return fs.length ? fs[0].manager || '' : '';
}

// ago says a time as "3m ago".
export function ago(t, now = Date.now()) {
  const ms = now - new Date(t).getTime();
  if (!Number.isFinite(ms)) return '';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

// imageTag is an image's tag, without a digest: docker.io/istio/proxyv2:1.24.1 → 1.24.1.
export function imageTag(image) {
  const i = String(image || '').split('@')[0];
  const slash = i.lastIndexOf('/');
  const colon = i.lastIndexOf(':');
  return colon > slash ? i.slice(colon + 1) : '';
}

// versionOf is the Istio version in an image tag: 1.24.1-distroless → 1.24.1.
export const versionOf = (image) => {
  const t = imageTag(image);
  const m = /^(\d+\.\d+(?:\.\d+)?(?:-(?:alpha|beta|rc)\.?\d*)?)/.exec(t);
  return m ? m[1] : t;
};

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// PROTOCOLS are the port name prefixes Istio reads a protocol from.
export const PROTOCOLS = ['http', 'http2', 'https', 'grpc', 'grpc-web', 'tcp', 'tls', 'mongo', 'mysql', 'redis', 'udp'];

// protocolOf is a Service port's protocol as Istio sees it: its
// appProtocol, else the prefix of its name; '' when Istio must sniff it.
export function protocolOf(port) {
  const p = obj(port);
  if (p.appProtocol) return String(p.appProtocol).replace(/^kubernetes\.io\/(h2c|ws|wss)$/, (m, x) => (x === 'h2c' ? 'http2' : 'http')).toLowerCase();
  const n = String(p.name || '').toLowerCase();
  const pre = n.split('-')[0];
  if (n === 'grpc-web' || n.startsWith('grpc-web-')) return 'grpc-web';
  if (PROTOCOLS.includes(pre)) return pre;
  if (p.protocol === 'UDP') return 'udp';
  return '';
}
