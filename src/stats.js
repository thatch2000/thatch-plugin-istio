// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// Live traffic without Prometheus: each proxy's own statistics, read
// through the API server's pod proxy (GET only, never Envoy's admin
// writes), sampled twice; the difference of istio_requests_total per
// source, destination, version and response code over the interval is
// the traffic in requests per second and its errors. A Prometheus in the
// cluster, when there is one, can be asked instead (promQuery).

import { arr } from './k8s.js';

// parse reads Prometheus' text format: [{ name, labels, value }]. names,
// when given, keeps only those metrics (a prefix match).
export function parse(text, names = null) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line || line[0] === '#') continue;
    if (names && !names.some((n) => line.startsWith(n))) continue;
    const brace = line.indexOf('{');
    const sp = line.lastIndexOf(' ');
    if (sp < 0) continue;
    let name;
    let labels = {};
    let rest;
    if (brace >= 0 && brace < sp) {
      name = line.slice(0, brace);
      const end = line.lastIndexOf('}');
      labels = parseLabels(line.slice(brace + 1, end));
      rest = line.slice(end + 1).trim();
    } else {
      name = line.slice(0, line.indexOf(' '));
      rest = line.slice(name.length).trim();
    }
    const value = Number(rest.split(/\s+/)[0]);
    if (Number.isFinite(value)) out.push({ name, labels, value });
  }
  return out;
}

function parseLabels(s) {
  const out = {};
  let i = 0;
  while (i < s.length) {
    const eq = s.indexOf('=', i);
    if (eq < 0) break;
    const k = s.slice(i, eq).trim().replace(/^,/, '').trim();
    let j = eq + 1;
    if (s[j] !== '"') break;
    j++;
    let v = '';
    while (j < s.length && s[j] !== '"') {
      if (s[j] === '\\' && j + 1 < s.length) { const c = s[j + 1]; v += c === 'n' ? '\n' : c; j += 2; } else { v += s[j]; j++; }
    }
    out[k] = v;
    i = j + 1;
    while (i < s.length && (s[i] === ',' || s[i] === ' ')) i++;
  }
  return out;
}

const keyOf = (m) => `${m.name}{${Object.keys(m.labels).sort().map((k) => `${k}=${m.labels[k]}`).join(',')}}`;

// delta: the increase of each counter from one sample to the next, per
// second. A counter that went down (its proxy restarted) counts from 0.
export function delta(before, after, seconds) {
  const b = new Map(before.map((m) => [keyOf(m), m.value]));
  return after.map((m) => {
    const was = b.get(keyOf(m));
    const d = was === undefined ? 0 : m.value >= was ? m.value - was : m.value;
    return { ...m, value: m.value, delta: d, rate: seconds > 0 ? d / seconds : 0 };
  });
}

const REQ = 'istio_requests_total';
const TCP = 'istio_tcp_connections_opened_total';
export const TRAFFIC_METRICS = [REQ, TCP];

const wl = (labels, side) => ({ ns: labels[`${side}_workload_namespace`] || '', workload: labels[`${side}_workload`] || 'unknown', version: labels[`${side}_version`] || '' });

// edges: the traffic of rated istio_requests_total samples, as edges from a
// workload to a service and its workload's version: [{ srcNs,
// srcWorkload, dstService, dstServiceNs, dstNs, dstWorkload, dstVersion,
// rps, err (5xx/s), e4xx, codes, mtls, plain, flags }]. A request is
// counted once: by its destination's proxy when it has one, else by its
// source's; and by its source's when it failed before it got there (an
// injected fault, no healthy upstream), as an edge without a destination
// workload.
export function edges(rated) {
  const req = rated.filter((m) => m.name === REQ);
  const by = new Map();
  const dstReported = new Set();
  for (const m of req) if (m.labels.reporter === 'destination') dstReported.add(pairKey(m.labels));
  for (const m of req) {
    const l = m.labels;
    // A source's count is the destination's, but for requests that never
    // got there: an injected fault, no healthy upstream, no route.
    const local = l.reporter === 'source' && dstReported.has(pairKey(l)) && localFailure(l.response_flags);
    if (l.reporter === 'source' && dstReported.has(pairKey(l)) && !local) continue;
    if (l.reporter !== 'source' && l.reporter !== 'destination' && l.reporter !== 'waypoint') continue;
    const k = local ? `${pairKey(l)}|local` : `${pairKey(l)}|${l.destination_version || ''}`;
    if (!by.has(k)) {
      const s = wl(l, 'source');
      const d = local ? { ns: l.destination_service_namespace || '', workload: 'unknown', version: '' } : wl(l, 'destination');
      by.set(k, {
        srcNs: s.ns, srcWorkload: s.workload, srcVersion: s.version,
        dstService: l.destination_service_name || l.destination_service || 'unknown', dstServiceNs: l.destination_service_namespace || d.ns,
        dstHost: l.destination_service || '', dstNs: d.ns, dstWorkload: d.workload, dstVersion: d.version,
        rps: 0, err: 0, e4xx: 0, total: 0, codes: {}, mtls: false, plain: false, flags: {}, protocol: l.request_protocol || 'http', reporter: l.reporter,
      });
    }
    const e = by.get(k);
    e.rps += m.rate;
    e.total += m.value;
    const code = l.response_code || '0';
    e.codes[code] = (e.codes[code] || 0) + m.rate;
    if (/^5/.test(code) || code === '0') e.err += m.rate;
    if (/^4/.test(code)) e.e4xx += m.rate;
    if (l.response_flags && l.response_flags !== '-' && m.rate > 0) e.flags[l.response_flags] = (e.flags[l.response_flags] || 0) + m.rate;
    if (l.reporter === 'destination') {
      if (l.connection_security_policy === 'mutual_tls' && m.rate > 0) e.mtls = true;
      if (l.connection_security_policy === 'none' && m.rate > 0) e.plain = true;
    }
  }
  return [...by.values()].filter((e) => e.total > 0).sort((a, b) => b.rps - a.rps);
}

const LOCAL = ['FI', 'UH', 'UF', 'UO', 'URX', 'NR', 'NC', 'UAEX', 'RL'];
const localFailure = (flags) => !!flags && flags !== '-' && flags.split(',').some((f) => LOCAL.includes(f));

const pairKey = (l) => `${l.source_workload_namespace}/${l.source_workload}>${l.destination_service || l.destination_service_name}`;

// bySubset: the traffic to a service per destination version: [{ version,
// rps, err, rate (error share 0…1) }], for a canary's decision.
export function bySubset(es, service, ns) {
  const out = new Map();
  for (const e of es) {
    if (e.dstService !== service || (ns && e.dstServiceNs !== ns)) continue;
    const v = e.dstVersion || '—';
    if (!out.has(v)) out.set(v, { version: v, rps: 0, err: 0 });
    const x = out.get(v);
    x.rps += e.rps;
    x.err += e.err;
  }
  return [...out.values()].map((x) => ({ ...x, rate: x.rps > 0 ? x.err / x.rps : 0 })).sort((a, b) => a.version.localeCompare(b.version));
}

// statsPath is a pod's proxy's statistics, through the API server's pod
// proxy: 15090 is Envoy's own Prometheus endpoint, 15020 the agent's
// (Envoy's merged with istio-agent's).
export const statsPath = (ns, pod, port = 15090) => `/api/v1/namespaces/${encodeURIComponent(ns)}/pods/${encodeURIComponent(pod)}:${port}/proxy/stats/prometheus`;

// fetchStats reads one pod's statistics: { ok, metrics } or { ok: false,
// status, error }.
export async function fetchStats(api, ns, pod, { port = 15090, names = TRAFFIC_METRICS } = {}) {
  try {
    const r = await api.request({ method: 'GET', path: statsPath(ns, pod, port), headers: { Accept: 'text/plain' } });
    if (r.status < 200 || r.status >= 300) {
      let msg = '';
      try { msg = JSON.parse(r.text).message || ''; } catch { msg = String(r.text || '').slice(0, 200); }
      return { ok: false, status: r.status, error: msg || `HTTP ${r.status}` };
    }
    return { ok: true, metrics: parse(r.text, names) };
  } catch (e) {
    return { ok: false, status: e.status || 0, error: e.message || String(e) };
  }
}

// sample reads the pods' statistics twice, `seconds` apart, and gives
// their rates: { at, seconds, rated, edges, read, failed, refused }.
// refused is the window's or server's reason when every read was refused.
export async function sample(api, pods, { seconds = 5, port = 15090, wait = (ms) => new Promise((r) => setTimeout(r, ms)), limit = 40, now = () => Date.now() } = {}) {
  const ps = pods.slice(0, limit);
  const read = () => Promise.all(ps.map((p) => fetchStats(api, p.metadata.namespace, p.metadata.name, { port })));
  const t0 = now();
  const a = await read();
  if (a.every((x) => !x.ok)) {
    const first = a[0];
    return { at: t0, seconds: 0, rated: [], edges: [], read: 0, failed: a.length, refused: first ? first.error : 'no proxy to read', status: first ? first.status : 0 };
  }
  await wait(seconds * 1000);
  const b = await read();
  const dt = (now() - t0) / 1000;
  const rated = [];
  a.forEach((x, i) => { if (x.ok && b[i].ok) rated.push(...delta(x.metrics, b[i].metrics, dt)); });
  return { at: now(), seconds: dt, rated, edges: edges(rated), read: b.filter((x) => x.ok).length, failed: b.filter((x) => !x.ok).length, refused: '' };
}

// ------------------------------------------------------------ one proxy --

const PROXY_METRICS = [
  'envoy_cluster_manager_cds_update_', 'envoy_listener_manager_lds_update_', 'envoy_cluster_manager_cds_update_time',
  'envoy_server_uptime', 'envoy_server_state', 'envoy_server_live', 'envoy_server_total_connections', 'envoy_server_memory_allocated',
  'envoy_http_rbac', 'envoy_tcp{authz', 'istio_agent_cert_expiry_seconds', 'istio_build', 'istio_requests_total',
  'envoy_cluster_upstream_cx_active', 'envoy_cluster_upstream_rq_pending_overflow', 'envoy_cluster_outlier_detection_ejections_active',
  'istio_agent_xds_proxy_requests', 'istio_agent_pilot_xds',
];

// proxyHealth reads one proxy's sync and health from the agent's
// statistics (15020): its configuration accepted or rejected, when last,
// its certificate's expiry, RBAC decisions, connections.
export function proxyHealth(metrics) {
  const one = (n, f = () => true) => { const m = metrics.find((x) => x.name === n && f(x.labels)); return m ? m.value : null; };
  const sum = (n, f = () => true) => metrics.filter((x) => x.name === n && f(x.labels)).reduce((a, x) => a + x.value, 0);
  const xds = (t, prefix) => ({
    type: t, success: one(`${prefix}_success`), rejected: one(`${prefix}_rejected`), failure: one(`${prefix}_failure`), attempt: one(`${prefix}_attempt`),
  });
  const cds = xds('clusters', 'envoy_cluster_manager_cds_update');
  const lds = xds('listeners', 'envoy_listener_manager_lds_update');
  const certExp = one('istio_agent_cert_expiry_seconds');
  const updated = one('envoy_cluster_manager_cds_update_time');
  const rbac = {};
  for (const m of metrics.filter((x) => x.name === 'envoy_http_rbac' || (x.name === 'envoy_tcp' && 'authz_enforce_result' in x.labels))) {
    const k = m.labels.authz_enforce_result || (m.labels.authz_dry_run_result ? `dry run ${m.labels.authz_dry_run_result}` : '');
    if (k) rbac[k] = (rbac[k] || 0) + m.value;
  }
  const state = one('envoy_server_state');
  return {
    version: (metrics.find((x) => x.name === 'istio_build') || { labels: {} }).labels.tag || '',
    uptime: one('envoy_server_uptime'), state: state === null ? '' : ['live', 'draining', 'pre-initializing', 'initializing'][state] || String(state),
    cds, lds, rejected: (cds.rejected || 0) + (lds.rejected || 0),
    synced: cds.success !== null && lds.success !== null && (cds.rejected || 0) === 0 && (lds.rejected || 0) === 0,
    updatedAt: updated ? new Date(updated).toISOString() : '',
    certExpiresIn: certExp, rbac,
    connections: one('envoy_server_total_connections'),
    activeUpstream: sum('envoy_cluster_upstream_cx_active'),
    ejected: sum('envoy_cluster_outlier_detection_ejections_active'),
    overflow: sum('envoy_cluster_upstream_rq_pending_overflow'),
    requests: sum('istio_requests_total'),
  };
}
export { PROXY_METRICS };

// ------------------------------------------------------------ Prometheus --

// prometheusOf finds a Prometheus among the services: one named
// prometheus (or with app.kubernetes.io/name=prometheus) with a port 9090.
export function prometheusOf(services) {
  const s = arr(services).find((x) => (/prometheus/.test(x.metadata.name) || (x.metadata.labels || {})['app.kubernetes.io/name'] === 'prometheus')
    && arr(x.spec && x.spec.ports).some((p) => p.port === 9090) && !/operator|alertmanager|node-exporter|pushgateway/.test(x.metadata.name));
  return s ? { namespace: s.metadata.namespace, name: s.metadata.name, port: 9090 } : null;
}

// promQuery asks a Prometheus through the API server's service proxy.
export async function promQuery(api, prom, query) {
  const path = `/api/v1/namespaces/${encodeURIComponent(prom.namespace)}/services/${encodeURIComponent(prom.name)}:${prom.port}/proxy/api/v1/query`;
  const r = await api.json(path, { query: { query } });
  return arr(r && r.data && r.data.result).map((x) => ({ labels: x.metric || {}, value: Number(x.value && x.value[1]) }));
}

// promEdges: edges from a Prometheus' istio_requests_total rates, the
// same shape as edges().
export async function promEdges(api, prom, window = '1m') {
  const res = await promQuery(api, prom, `sum by (reporter, source_workload, source_workload_namespace, destination_service, destination_service_name, destination_service_namespace, destination_workload, destination_workload_namespace, destination_version, response_code, connection_security_policy, response_flags) (rate(istio_requests_total[${window}]))`);
  return edges(res.map((r) => ({ name: REQ, labels: r.labels, value: r.value, rate: r.value })));
}
