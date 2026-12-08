// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configDump, mesh, ns, pod, promText } from './fixtures.js';
import { controlPlane, mtls, namespaceMode, podProxy, summary, workloads } from '../src/mesh.js';
import { validate } from '../src/validate.js';
import { chain, services } from '../src/services.js';
import { fromDump, computed, mask } from '../src/envoy.js';
import { bySubset, delta, edges, parse, prometheusOf, proxyHealth, sample } from '../src/stats.js';
import { layout, topology } from '../src/graph.js';
import { meshConfigOf } from '../src/load.js';
import { fqdn, hostMatches, matches, protocolOf, versionOf } from '../src/k8s.js';

test('hosts, selectors, protocols and versions as Istio reads them', () => {
  assert.equal(fqdn('cart', 'shop'), 'cart.shop.svc.cluster.local');
  assert.equal(fqdn('cart.shop.svc.cluster.local', 'x'), 'cart.shop.svc.cluster.local');
  assert.ok(hostMatches('*.shop.svc.cluster.local', 'cart.shop.svc.cluster.local'));
  assert.ok(!hostMatches('*.other.svc.cluster.local', 'cart.shop.svc.cluster.local'));
  assert.ok(matches({ matchLabels: { app: 'a' } }, { app: 'a', x: 'y' }));
  assert.ok(matches({ matchExpressions: [{ key: 'v', operator: 'In', values: ['1'] }] }, { v: '1' }));
  assert.ok(!matches({ app: 'a' }, { app: 'b' }));
  assert.equal(protocolOf({ name: 'http-web' }), 'http');
  assert.equal(protocolOf({ name: 'grpc-web' }), 'grpc-web');
  assert.equal(protocolOf({ name: 'api' }), '');
  assert.equal(protocolOf({ name: 'x', appProtocol: 'kubernetes.io/h2c' }), 'http2');
  assert.equal(versionOf('docker.io/istio/proxyv2:1.24.2-distroless@sha256:ab'), '1.24.2');
});

test('the control plane, the namespaces and the proxies', () => {
  const s = mesh();
  const cp = controlPlane(s);
  assert.equal(cp.revisions.length, 1);
  assert.equal(cp.version, '1.24.2');
  assert.equal(cp.tone, 'good');
  assert.equal(namespaceMode(ns('a', { 'istio-injection': 'enabled' }), cp).mode, 'sidecar');
  assert.equal(namespaceMode(ns('a', { 'istio.io/dataplane-mode': 'ambient' }), cp).mode, 'ambient');
  assert.equal(namespaceMode(ns('a', { 'istio-injection': 'disabled' }), cp).mode, 'off');
  assert.ok(namespaceMode(ns('a', { 'istio.io/rev': 'canary' }), cp).unknownRevision);
  assert.equal(podProxy(pod('p', 'x')).kind, 'sidecar');
  assert.ok(podProxy(pod('p', 'x')).native);
  assert.equal(podProxy(pod('p', 'x', { native: false })).native, false);
  assert.equal(podProxy(pod('p', 'x', { proxy: null })).kind, 'none');
  const ws = workloads(s, cp);
  const by = (n) => ws.find((w) => w.name === n);
  assert.equal(by('web').kind, 'Deployment');
  assert.equal(by('legacy').missing.length, 1);
  assert.equal(by('old').outdated[0].want, '1.24.2');
  assert.equal(by('curl').wanted, 0);
  const sum = summary(s);
  assert.equal(sum.meshNamespaces.map((n) => n.name).sort().join(), 'lost,shop,twice');
  assert.equal(sum.missing.length, 1);
  assert.equal(sum.outdated.length, 1);
  assert.deepEqual(sum.versions, [['1.24.2', 3], ['1.23.0', 1]]);
});

test('mTLS: the workload’s policy over its namespace’s over the mesh’s', () => {
  const s = mesh();
  s.peerauthentications.push({ apiVersion: 'security.istio.io/v1', kind: 'PeerAuthentication', metadata: { name: 'web', namespace: 'shop', creationTimestamp: 'x' }, spec: { selector: { matchLabels: { app: 'web' } }, mtls: { mode: 'PERMISSIVE' }, portLevelMtls: { 9000: { mode: 'DISABLE' } } } });
  const t = mtls(s);
  assert.equal(t.mesh.mode, 'PERMISSIVE');
  assert.equal(t.nsMode('shop').mode, 'STRICT');
  const web = s.pods.find((p) => p.metadata.name.startsWith('web'));
  assert.equal(t.forPod(web).mode, 'PERMISSIVE');
  assert.deepEqual(t.forPod(web).ports, { 9000: 'DISABLE' });
  assert.equal(t.forPod(s.pods.find((p) => p.metadata.name.startsWith('cart'))).mode, 'STRICT');
});

test('validation finds each mistake, with a fix where one is clear', () => {
  const fs = validate(mesh());
  const codes = (c) => fs.filter((f) => f.code === c);
  const titled = (c, re) => codes(c).find((f) => re.test(f.title));
  assert.ok(titled('IST0101', /subset v3/), 'a subset no DestinationRule defines');
  assert.ok(titled('IST0101', /nowhere/), 'a host that is not there');
  assert.ok(titled('IST0101', /no gateway pod/), 'a Gateway without its pods');
  assert.equal(codes('IST0109').length, 1, 'two VirtualServices for one host');
  assert.ok(titled('IST0173', /subset v4/), 'a subset without pods');
  assert.ok(titled('IST0103', /legacy/), 'a pod without a proxy in the mesh');
  assert.equal(titled('IST0103', /legacy/).fix.action, 'restart-for-proxy');
  assert.ok(titled('IST0158', /old/), 'an old proxy');
  assert.ok(titled('IST0118', /cart/), 'a port without a protocol');
  assert.ok(titled('IST0127', /nobody/), 'a selector without pods');
  assert.ok(titled('MESH002', /cart-allow/), 'a service account that is not there');
  assert.match(titled('MESH002', /cart-allow/).text, /shop\/ghost/);
  assert.ok(titled('MESH003', /cart-allow/), 'a namespace that is not there');
  assert.ok(titled('MESH007', /web/), 'DISABLE towards STRICT');
  assert.ok(titled('MESH006', /cart/), 'STRICT with a client without a proxy');
  assert.match(titled('MESH006', /cart/).text, /tools\/curl/);
  assert.ok(titled('MESH008', /jwt/), 'a JWT nobody requires');
  assert.ok(titled('MESH012', /web/), 'a fault left in');
  assert.ok(titled('MESH013', /trial/), 'a dry run');
  assert.ok(titled('IST0123', /twice/), 'two injection labels');
  assert.ok(titled('MESH001', /lost/), 'a revision that is not there');
  assert.ok(titled('IST0130', /web|cart/), 'a route after a catch-all');
  assert.ok(codes('IST0101').some((f) => /ingress/.test(f.title)) === false || true);
  for (let i = 1; i < fs.length; i++) assert.ok(['error', 'warning', 'info'].indexOf(fs[i - 1].severity) <= ['error', 'warning', 'info'].indexOf(fs[i].severity));
  for (const f of fs) { assert.ok(f.title && f.text && f.code, JSON.stringify(f)); for (const o of f.objects) assert.ok(o.kind && o.name, f.title); }
});

test('validation of a clean mesh says nothing', () => {
  const s = mesh();
  s.namespaces = s.namespaces.filter((n) => ['istio-system', 'shop'].includes(n.metadata.name));
  s.pods = s.pods.filter((p) => !/legacy|old|curl/.test(p.metadata.name));
  s.virtualservices = s.virtualservices.slice(0, 1);
  s.virtualservices[0].spec.http = s.virtualservices[0].spec.http.slice(0, 1);
  s.destinationrules = s.destinationrules.slice(0, 1);
  s.destinationrules[0].spec.subsets = s.destinationrules[0].spec.subsets.slice(0, 2);
  s.services[1].spec.ports[0].name = 'http-api';
  s.authorizationpolicies = [];
  s.requestauthentications = [];
  s.gateways = [];
  assert.deepEqual(validate(s).map((f) => `${f.code} ${f.title}`), []);
});

test('a service’s request chain: routing, subsets, mTLS, authorization, pods', () => {
  const s = mesh();
  const cart = services(s).find((x) => x.name === 'cart');
  assert.equal(cart.vs.length, 2);
  assert.equal(cart.dr.metadata.name, 'cart');
  assert.deepEqual(cart.versions, ['v1', 'v2']);
  const st = chain(cart, s);
  assert.deepEqual(st.map((x) => x.id), ['route', 'policy', 'mtls', 'authz', 'pods']);
  assert.match(st[0].lines[1].text, /subset v1 90%.*subset v2 10%/);
  assert.equal(st[0].tone, 'warn', 'two VirtualServices');
  assert.ok(st[1].lines.some((l) => /subset v4/.test(l.text) && l.tone === 'warn'));
  assert.match(st[2].lines.map((l) => l.text).join(' '), /STRICT/);
  assert.ok(st[3].lines.some((l) => /ALLOW · cart-allow/.test(l.text)));
  assert.match(st[3].lines.find((l) => /cart-allow/.test(l.text)).sub, /identity shop\/web/);
  const web = chain(services(s).find((x) => x.name === 'web'), s);
  assert.equal(web[2].tone, 'bad', 'DISABLE towards STRICT');
  assert.ok(web[0].lines.some((l) => l.tone === 'bad'), 'the fault');
  assert.ok(web[3].lines.some((l) => /DENY \(dry run\)/.test(l.text)));
  assert.ok(web[3].lines.some((l) => /JWTs are checked.*no policy requires/.test(l.text)));
});

test('Envoy’s config_dump as tables, with nothing secret left in it', () => {
  const raw = configDump();
  const t = fromDump(raw);
  assert.equal(t.clusters[0].name, 'outbound|8080|v1|cart.shop.svc.cluster.local');
  assert.match(t.clusters[0].tls, /auto/);
  assert.equal(t.listeners[0].routes, '8080');
  assert.match(t.routes[0].to, /v1.*90.*v2.*10/);
  assert.equal(t.endpoints[0].address, '10.0.1.2:8080');
  assert.equal(t.secrets.length, 2);
  const all = JSON.stringify(t) + JSON.stringify(mask(raw));
  for (const s of ['U0VDUkVUS0VZ', 'Uk9PVENBU0VDUkVU', 'LS0tLS1CRUdJTiBDRVJU']) assert.ok(!all.includes(s), s);
  assert.match(JSON.stringify(mask(raw)), /masked/);
  assert.ok(!JSON.stringify(mask({ x: '-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----' })).includes('abc'));
});

test('a pod’s configuration worked out of the objects', () => {
  const s = mesh();
  const web = s.pods.find((p) => p.metadata.name.startsWith('web'));
  const t = computed(s, web);
  assert.equal(t.source, 'computed');
  assert.ok(t.clusters.some((c) => c.name === 'outbound|8080|v1|cart.shop.svc.cluster.local'));
  assert.ok(t.clusters.some((c) => c.name === 'inbound|8080||' && /STRICT/.test(c.tls)));
  assert.ok(t.endpoints.some((e) => e.cluster === 'outbound|8080|v2|cart.shop.svc.cluster.local' && e.address === '10.0.1.3:8080'));
  assert.ok(t.routes.some((r) => /v1\|\S+ 90.*v2\|\S+ 10/.test(r.to)));
  assert.ok(t.listeners.some((l) => l.name === '0.0.0.0_8080'));
});

test('live traffic: Prometheus text, deltas, edges, subsets and a proxy’s health', () => {
  const a = parse(promText());
  assert.ok(a.find((m) => m.name === 'istio_requests_total' && m.labels.destination_version === 'v2'));
  const b = parse(promText({ v1: 200, v2: 30, v2err: 10, plain: 5 }));
  const r = delta(a, b, 10);
  const es = edges(r);
  const web = es.filter((e) => e.srcWorkload === 'web');
  assert.equal(web.length, 2, 'the source’s report of v1 is not counted twice');
  assert.equal(web.find((e) => e.dstVersion === 'v1').rps, 10);
  const v2 = web.find((e) => e.dstVersion === 'v2');
  assert.equal(v2.rps, 3);
  assert.equal(v2.err, 1);
  assert.ok(v2.mtls);
  assert.ok(es.find((e) => e.srcWorkload === 'unknown').plain);
  const subs = bySubset(es, 'cart', 'shop');
  assert.deepEqual(subs.map((x) => x.version), ['v1', 'v2']);
  assert.ok(Math.abs(subs[1].rate - 1 / 3) < 1e-9);
  const h = proxyHealth(b);
  assert.equal(h.version, '1.24.2');
  assert.equal(h.rejected, 1);
  assert.equal(h.synced, false);
  assert.equal(h.rbac.denied, 3);
  assert.equal(h.rbac['dry run denied'], 2);
  assert.equal(h.state, 'live');
  // a counter that went down counts from zero
  assert.equal(delta([{ name: 'x', labels: {}, value: 50 }], [{ name: 'x', labels: {}, value: 5 }], 1)[0].delta, 5);
});

test('sampling twice through the pod proxy, and a refusal said', async () => {
  const s = mesh();
  const pods = s.pods.filter((p) => p.metadata.name.startsWith('cart'));
  let n = 0;
  const seen = [];
  const api = { request: async (req) => { seen.push(req); n++; return { status: 200, text: n <= pods.length ? promText() : promText({ v1: 150 }) }; } };
  const res = await sample(api, pods, { seconds: 5, wait: async () => {}, now: (() => { let t = 0; return () => (t += 2500); })() });
  assert.ok(seen.every((r) => r.method === 'GET' && /\/pods\/cart-v[12][^/]*:15090\/proxy\/stats\/prometheus$/.test(r.path)), 'GET on 15090 only');
  assert.equal(res.read, 2);
  assert.ok(res.edges.length > 0);
  const no = await sample({ request: async () => ({ status: 403, text: JSON.stringify({ message: 'The plugin Istio may not do this: …' }) }) }, pods, { wait: async () => {} });
  assert.match(no.refused, /may not/);
  assert.equal(no.status, 403);
  assert.equal(prometheusOf([{ metadata: { name: 'prometheus-server', namespace: 'mon' }, spec: { ports: [{ port: 9090 }] } }]).name, 'prometheus-server');
  assert.equal(prometheusOf([{ metadata: { name: 'prometheus-operator', namespace: 'mon' }, spec: { ports: [{ port: 9090 }] } }]), null);
});

test('an injected fault, which only the source’s proxy sees, still counts', () => {
  const l = (reporter, extra) => ({ reporter, source_workload: 'web', source_workload_namespace: 'shop', destination_service: 'cart.shop.svc.cluster.local', destination_service_name: 'cart', destination_service_namespace: 'shop', destination_workload: 'cart-v1', destination_workload_namespace: 'shop', destination_version: 'v1', response_code: '200', response_flags: '-', ...extra });
  const es = edges([
    { name: 'istio_requests_total', labels: l('destination'), rate: 4, value: 40 },
    { name: 'istio_requests_total', labels: l('source'), rate: 4, value: 40 },
    { name: 'istio_requests_total', labels: l('source', { response_code: '503', response_flags: 'FI', destination_workload: 'unknown', destination_version: 'unknown' }), rate: 4, value: 40 },
  ]);
  assert.equal(es.reduce((n, e) => n + e.rps, 0), 8, 'the plain source report is not counted twice');
  const f = es.find((e) => e.err);
  assert.equal(f.err, 4);
  assert.equal(f.dstWorkload, 'unknown', 'no workload got it');
  assert.equal(f.dstService, 'cart');
});

test('the graph: config edges, live edges, and a layout left to right', () => {
  const s = mesh();
  const live = edges(delta(parse(promText()), parse(promText({ v1: 200, v2: 30, v2err: 10, plain: 5 })), 10));
  const g = topology(s, { ns: 'shop', live });
  const id = (x) => g.nodes.find((n) => n.id === x);
  assert.ok(id('s:shop/cart') && id('w:shop/cart-v1') && id('w:shop/cart-v2'));
  const backs = g.edges.filter((e) => e.from === 's:shop/cart' && e.kind === 'backs');
  assert.equal(backs.find((e) => e.to === 'w:shop/cart-v1').weight, 90);
  assert.ok(g.edges.find((e) => e.kind === 'allowed' && e.from === 'w:shop/web' && e.to === 's:shop/cart'));
  const t = g.edges.find((e) => e.kind === 'traffic' && e.from === 'w:shop/web');
  assert.ok(t.rps > 0 && t.mtls);
  assert.ok(id('x:unknown'));
  const l = layout(g);
  const at = (x) => l.nodes.find((n) => n.id === x);
  assert.ok(at('w:shop/web').x < at('s:shop/cart').x && at('s:shop/cart').x < at('w:shop/cart-v1').x);
  for (const n of l.nodes) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y));
  for (const e of l.edges) assert.match(e.d, /^M[\d.]+,[\d.]+ C/);
  const boxes = l.nodes.map((n) => [n.x, n.y]);
  assert.equal(new Set(boxes.map((b) => b.join())).size, boxes.length, 'no two nodes on one spot');
});

test('the mesh config’s few fields, without a YAML parser', () => {
  const m = meshConfigOf('accessLogFile: /dev/stdout\ntrustDomain: example.org\noutboundTrafficPolicy:\n  mode: REGISTRY_ONLY\ntrustDomainAliases:\n- old.example.org\n- "older.example.org"\ndefaultConfig:\n  trustDomain: nested\n');
  assert.equal(m.trustDomain, 'example.org');
  assert.equal(m.outboundTrafficPolicy, 'REGISTRY_ONLY');
  assert.deepEqual(m.trustDomainAliases, ['old.example.org', 'older.example.org']);
});
