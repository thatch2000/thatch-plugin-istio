// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// A proxy's configuration as tables: listeners, routes, clusters,
// endpoints and secrets, readable and searchable rather than one JSON.
//
//   fromDump(configDump)  Envoy's own config_dump, read through its admin
//                         port, with every certificate, key and token
//                         masked before anything shows it;
//   computed(snap, pod)   what istiod gives the pod's sidecar, worked out
//                         of the mesh's objects, when Envoy's admin port
//                         cannot be reached (Istio binds it to localhost).

import { arr, fqdn, hostMatches, labelsOf, matches, nameOf, nsOf, obj, protocolOf, serviceHost, shortHost, visibleFrom } from './k8s.js';
import { controlPlane, mtls as mtlsOf, podProxy } from './mesh.js';
import { destinations, drFor, matchWords, meshVs, podReady, podsOf, vsHosts } from './services.js';

// ------------------------------------------------------------ masking --

const SECRET_KEYS = new Set(['inline_bytes', 'inline_string', 'private_key', 'password', 'token', 'session_ticket_keys', 'hmac_secret', 'client_secret', 'access_token', 'id_token', 'refresh_token']);
const CERT_KEYS = new Set(['certificate_chain', 'trusted_ca', 'ocsp_staple', 'crl', 'local_jwks']);

// mask returns a copy of v with every secret value replaced by a word:
// keys, tokens and passwords, and certificates (their bytes say nothing
// to a person, and some are private). Names and references stay.
export function mask(v, key = '') {
  if (Array.isArray(v)) return v.map((x) => mask(x, key));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (CERT_KEYS.has(k) && x && typeof x === 'object') out[k] = maskedOf(x, 'certificate');
      else if (SECRET_KEYS.has(k) && (typeof x === 'string' || (x && typeof x === 'object'))) out[k] = typeof x === 'string' ? masked(x, 'secret') : maskedOf(x, 'secret');
      else out[k] = mask(x, k);
    }
    return out;
  }
  if (typeof v === 'string' && /-----BEGIN [A-Z ]*(PRIVATE KEY|CERTIFICATE)-----/.test(v)) return masked(v, /PRIVATE/.test(v) ? 'private key' : 'certificate');
  return v;
}
const masked = (s, what) => `••• ${what}, masked (${String(s).length} bytes)`;
const maskedOf = (x, what) => {
  const keep = {};
  for (const k of ['filename', 'environment_variable', 'name', 'sds_config']) if (x[k] !== undefined) keep[k] = x[k];
  const inl = x.inline_bytes ?? x.inline_string;
  return { ...keep, ...(inl !== undefined ? { inline: masked(inl, what) } : {}) };
};

// ------------------------------------------------------------ config_dump --

const typed = (dump, t) => arr(dump && dump.configs).find((c) => String(c['@type'] || '').endsWith(t)) || {};
const sockAddr = (a) => { const s = obj(obj(a).socket_address); return s.address !== undefined ? `${s.address}:${s.port_value}` : (obj(obj(a).pipe).path || ''); };

// fromDump: an Envoy config_dump (with ?include_eds), masked, as tables.
export function fromDump(raw) {
  const dump = mask(raw);
  const L = typed(dump, 'ListenersConfigDump');
  const listeners = [...arr(L.static_listeners).map((x) => x.listener), ...arr(L.dynamic_listeners).map((x) => obj(x.active_state).listener)].filter(Boolean).map((l) => {
    const filters = arr(l.filter_chains).flatMap((fc) => arr(fc.filters));
    const hcm = filters.filter((f) => /http_connection_manager/.test(f.name || ''));
    const tcp = filters.filter((f) => /tcp_proxy/.test(f.name || ''));
    return {
      name: l.name, address: sockAddr(l.address), chains: arr(l.filter_chains).length,
      routes: [...new Set(hcm.map((f) => obj(obj(obj(f.typed_config).rds)).route_config_name || (obj(f.typed_config).route_config ? 'inline' : '')).filter(Boolean))].join(', '),
      tcp: [...new Set(tcp.map((f) => obj(f.typed_config).cluster || 'weighted'))].join(', '),
      kind: hcm.length ? 'HTTP' : tcp.length ? 'TCP' : '—', direction: l.traffic_direction || '',
    };
  });
  const R = typed(dump, 'RoutesConfigDump');
  const routes = [...arr(R.static_route_configs), ...arr(R.dynamic_route_configs)].map((x) => x.route_config).filter(Boolean).flatMap((rc) => arr(rc.virtual_hosts).flatMap((vh) => arr(vh.routes).map((r) => {
    const m = obj(r.match);
    const rr = obj(r.route);
    const to = rr.cluster || arr(obj(rr.weighted_clusters).clusters).map((c) => `${c.name} ${c.weight}`).join(' · ') || (r.redirect ? 'redirect' : r.direct_response ? `answers ${r.direct_response.status}` : '');
    return {
      config: rc.name, host: vh.name, domains: arr(vh.domains).slice(0, 4).join(', ') + (arr(vh.domains).length > 4 ? ` +${vh.domains.length - 4}` : ''),
      match: m.prefix !== undefined ? `${m.prefix}*` : m.path || (m.safe_regex ? `~ ${m.safe_regex.regex}` : '') || '*', to,
      timeout: rr.timeout || '', retries: obj(rr.retry_policy).num_retries ? `${rr.retry_policy.num_retries}×` : '', name: r.name || '',
    };
  })));
  const C = typed(dump, 'ClustersConfigDump');
  const clusters = [...arr(C.static_clusters), ...arr(C.dynamic_active_clusters)].map((x) => x.cluster).filter(Boolean).map((c) => ({
    name: c.name, type: c.type || (c.cluster_type ? obj(c.cluster_type).name : 'EDS'), lb: c.lb_policy || 'LEAST_REQUEST',
    tls: c.transport_socket ? (/tls/.test(obj(c.transport_socket).name || '') ? 'TLS' : obj(c.transport_socket).name) : arr(c.transport_socket_matches).length ? `auto (${arr(c.transport_socket_matches).map((t) => t.name).join(', ')})` : 'plain',
    outlier: c.outlier_detection ? `${obj(c.outlier_detection).consecutive_5xx ?? 5}×5xx` : '', breakers: arr(obj(c.circuit_breakers).thresholds).length ? 'set' : '',
  }));
  const E = typed(dump, 'EndpointsConfigDump');
  const endpoints = [...arr(E.static_endpoint_configs), ...arr(E.dynamic_endpoint_configs)].map((x) => x.endpoint_config).filter(Boolean).flatMap((ec) => arr(ec.endpoints).flatMap((le) => arr(le.lb_endpoints).map((e) => ({
    cluster: ec.cluster_name, address: sockAddr(obj(e.endpoint).address), health: e.health_status || 'HEALTHY', weight: e.load_balancing_weight || 1, locality: [obj(le.locality).zone, obj(le.locality).sub_zone].filter(Boolean).join('/'),
  }))));
  const S = typed(dump, 'SecretsConfigDump');
  const secrets = [...arr(S.static_secrets), ...arr(S.dynamic_active_secrets)].map((s) => ({
    name: s.name, kind: obj(s.secret).tls_certificate ? 'certificate and key' : obj(s.secret).validation_context ? 'trusted CA' : 'secret',
    updated: s.last_updated || '', value: 'masked',
  }));
  return { source: 'envoy', listeners, routes, clusters, endpoints, secrets };
}

// ------------------------------------------------------------ computed --

// computed: the configuration istiod builds for a pod's sidecar, from the
// objects: an outbound cluster per service port (and per subset), its
// endpoints (the pods), the routes of its VirtualServices, the listeners
// for its ports; inbound for the pod's own. A guide, not the proxy's
// word: Envoy's own config_dump is that.
export function computed(snap, pod, { limit = 400 } = {}) {
  const cp = controlPlane(snap);
  const tls = mtlsOf(snap, cp);
  const ns = nsOf(pod);
  const svcs = arr(snap.services).filter((s) => nameOf(s) !== 'kubernetes' || nsOf(s) === 'default');
  const sidecar = arr(snap.sidecars).find((s) => nsOf(s) === ns && (!s.spec.workloadSelector || matches(obj(s.spec.workloadSelector.labels), labelsOf(pod))))
    || arr(snap.sidecars).find((s) => nsOf(s) === cp.rootNamespace && !s.spec.workloadSelector);
  const egress = sidecar ? arr(sidecar.spec.egress).flatMap((e) => arr(e.hosts)) : ['*/*'];
  const visible = (s) => egress.some((h) => {
    const [n, host] = h.includes('/') ? h.split('/') : ['*', h];
    const nsOk = n === '*' || n === nsOf(s) || (n === '.' && nsOf(s) === ns) || (n === '~' && false);
    return nsOk && (host === '*' || hostMatches(fqdn(host, nsOf(s)), serviceHost(s)));
  });
  const clusters = [];
  const endpoints = [];
  const routes = [];
  const listeners = [{ name: 'virtualOutbound', address: '0.0.0.0:15001', kind: 'TCP', direction: 'OUTBOUND', chains: 1, routes: '', tcp: 'PassthroughCluster' }, { name: 'virtualInbound', address: '0.0.0.0:15006', kind: 'TCP', direction: 'INBOUND', chains: 1, routes: '', tcp: 'InboundPassthroughCluster' }];
  const httpPorts = new Map();
  for (const s of svcs.filter(visible)) {
    const host = serviceHost(s);
    const ps = podsOf(s, snap.pods);
    const dr = drFor(host, snap.destinationrules, { clientNs: ns, serviceNs: nsOf(s), rootNs: cp.rootNamespace });
    const tp = obj(dr && dr.spec.trafficPolicy);
    const serverProxied = ps.some((p) => podProxy(p).kind === 'sidecar');
    const tlsWord = obj(tp.tls).mode || (serverProxied ? 'ISTIO_MUTUAL (auto)' : 'plain');
    for (const port of arr(obj(s.spec).ports)) {
      const proto = protocolOf(port);
      const subsets = ['', ...arr(dr && dr.spec.subsets).map((x) => x.name)];
      for (const sub of subsets) {
        const name = `outbound|${port.port}|${sub}|${host}`;
        const sset = sub ? arr(dr.spec.subsets).find((x) => x.name === sub) : null;
        const sp = sset ? ps.filter((p) => matches(obj(sset.labels), labelsOf(p))) : ps;
        clusters.push({ name, type: obj(s.spec).type === 'ExternalName' ? 'STRICT_DNS' : 'EDS', lb: obj(tp.loadBalancer).simple || (obj(tp.loadBalancer).consistentHash ? 'RING_HASH' : 'LEAST_REQUEST'), tls: tlsWord, outlier: tp.outlierDetection ? `${tp.outlierDetection.consecutive5xxErrors ?? 5}×5xx` : '', breakers: tp.connectionPool ? 'set' : '' });
        for (const p of sp) {
          const tgt = typeof port.targetPort === 'number' ? port.targetPort : (arr(p.spec.containers).flatMap((c) => arr(c.ports)).find((x) => x.name === port.targetPort) || { containerPort: port.port }).containerPort;
          endpoints.push({ cluster: name, address: `${obj(p.status).podIP || '?'}:${tgt}`, health: podReady(p) ? 'HEALTHY' : 'UNHEALTHY', weight: 1, locality: labelsOf(p)['topology.kubernetes.io/zone'] || '' });
        }
      }
      if (proto === 'http' || proto === 'http2' || proto === 'grpc' || proto === 'grpc-web' || proto === '') {
        if (!httpPorts.has(port.port)) httpPorts.set(port.port, []);
        httpPorts.get(port.port).push({ s, host, port });
      } else {
        listeners.push({ name: `${obj(s.spec).clusterIP}_${port.port}`, address: `${obj(s.spec).clusterIP}:${port.port}`, kind: 'TCP', direction: 'OUTBOUND', chains: 1, routes: '', tcp: `outbound|${port.port}||${host}` });
      }
    }
  }
  const vss = arr(snap.virtualservices).filter((v) => meshVs(v) && visibleFrom(v, ns));
  for (const [port, list] of [...httpPorts].sort((a, b) => a[0] - b[0])) {
    listeners.push({ name: `0.0.0.0_${port}`, address: `0.0.0.0:${port}`, kind: 'HTTP', direction: 'OUTBOUND', chains: 1, routes: String(port), tcp: '' });
    for (const { s, host } of list) {
      const vs = vss.find((v) => vsHosts(v).some((h) => hostMatches(h, host)));
      const domains = [host, shortHost(host), nameOf(s), obj(s.spec).clusterIP].filter(Boolean).map((d) => `${d}:${port}`).join(', ');
      if (vs) {
        for (const r of arr(obj(vs.spec).http)) {
          const ds = destinations(r, nsOf(vs));
          routes.push({ config: String(port), host: `${host}:${port}`, domains, match: matchWords(r), to: ds.map((d) => `outbound|${d.port || port}|${d.subset}|${d.host}${ds.length > 1 ? ` ${d.weight}` : ''}`).join(' · ') || (r.redirect ? 'redirect' : ''), timeout: r.timeout || '', retries: r.retries ? `${r.retries.attempts}×` : '', name: `${nsOf(vs)}/${nameOf(vs)}` });
        }
      } else {
        routes.push({ config: String(port), host: `${host}:${port}`, domains, match: '/*', to: `outbound|${port}||${host}`, timeout: '', retries: '2× (default)', name: 'default' });
      }
    }
  }
  // inbound: the pod's own ports
  const own = svcs.filter((s) => nsOf(s) === ns && matches(obj(obj(s.spec).selector), labelsOf(pod)) && Object.keys(obj(obj(s.spec).selector)).length);
  const mode = tls.forPod(pod).mode;
  for (const s of own) {
    for (const port of arr(obj(s.spec).ports)) {
      const tgt = typeof port.targetPort === 'number' ? port.targetPort : port.port;
      clusters.push({ name: `inbound|${tgt}||`, type: 'ORIGINAL_DST', lb: 'CLUSTER_PROVIDED', tls: `takes ${mode}`, outlier: '', breakers: '' });
      endpoints.push({ cluster: `inbound|${tgt}||`, address: `127.0.0.1:${tgt}`, health: 'HEALTHY', weight: 1, locality: '' });
    }
  }
  const px = podProxy(pod);
  const secrets = px.kind === 'sidecar' ? [{ name: 'default', kind: 'certificate and key', updated: '', value: 'masked' }, { name: 'ROOTCA', kind: 'trusted CA', updated: '', value: 'masked' }] : [];
  const cut = (l) => l.slice(0, limit);
  return { source: 'computed', listeners: cut(listeners), routes: cut(routes), clusters: cut(clusters), endpoints: cut(endpoints), secrets, sidecar: sidecar ? `${nsOf(sidecar)}/${nameOf(sidecar)}` : '', truncated: [listeners, routes, clusters, endpoints].some((l) => l.length > limit) };
}

// dumpPath is Envoy's config_dump through the API server's pod proxy.
// Istio binds Envoy's admin port to localhost, so this answers only for
// proxies that bind it to the pod's address.
export const dumpPath = (ns, pod) => `/api/v1/namespaces/${encodeURIComponent(ns)}/pods/${encodeURIComponent(pod)}:15000/proxy/config_dump`;

// readDump tries Envoy's own config_dump; null when it cannot be read.
export async function readDump(api, ns, pod) {
  try {
    const r = await api.request({ method: 'GET', path: dumpPath(ns, pod), query: { include_eds: 'true' }, headers: { Accept: 'application/json' } });
    if (r.status !== 200) return { ok: false, status: r.status, error: errText(r) };
    return { ok: true, tables: fromDump(JSON.parse(r.text)) };
  } catch (e) {
    return { ok: false, status: e.status || 0, error: e.message };
  }
}
const errText = (r) => { try { return JSON.parse(r.text).message || `HTTP ${r.status}`; } catch { return String(r.text || '').slice(0, 160) || `HTTP ${r.status}`; } };
