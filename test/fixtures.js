// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// A synthetic mesh, made up for the tests: istiod 1.24.2 in istio-system;
// the namespace shop in the mesh (STRICT), with web, cart v1 and v2, a
// pod that started before injection and one with an old proxy; tools,
// outside the mesh, with a client; and objects with the mistakes the
// validation is to find. No name of a real cluster.

const T0 = '2026-01-10T10:00:00Z';
let uid = 0;
const meta = (name, namespace, extra = {}) => ({ name, ...(namespace ? { namespace } : {}), uid: `u${++uid}`, creationTimestamp: T0, ...extra });

export const ns = (name, labels = {}) => ({ apiVersion: 'v1', kind: 'Namespace', metadata: meta(name, '', { labels }) });

export function pod(name, namespace, { labels = {}, proxy = '1.24.2', native = true, ready = true, sa = 'default', owner = null, ip = '10.0.0.1', ports = [8080], annotations = {} } = {}) {
  const app = { name: 'app', image: 'example.com/app:1', ports: ports.map((p) => ({ containerPort: p })) };
  const px = proxy ? { name: 'istio-proxy', image: `docker.io/istio/proxyv2:${proxy}`, ...(native ? { restartPolicy: 'Always' } : {}) } : null;
  const ann = { ...annotations };
  if (proxy) ann['sidecar.istio.io/status'] = JSON.stringify({ initContainers: ['istio-init', 'istio-proxy'], revision: 'default' });
  return {
    apiVersion: 'v1', kind: 'Pod',
    metadata: meta(name, namespace, { labels: { ...labels, ...(proxy ? { 'security.istio.io/tlsMode': 'istio' } : {}) }, annotations: ann, ownerReferences: owner ? [{ kind: 'ReplicaSet', name: owner, controller: true }] : [] }),
    spec: { serviceAccountName: sa, containers: px && !native ? [app, px] : [app], initContainers: px && native ? [px] : [] },
    status: { phase: 'Running', podIP: ip, conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }], initContainerStatuses: px && native ? [{ name: 'istio-proxy', ready: true, restartCount: 0 }] : [], containerStatuses: [{ name: 'app', ready }] },
  };
}

export const deploy = (name, namespace, labels, image = 'example.com/app:1', extra = {}) => ({
  apiVersion: 'apps/v1', kind: 'Deployment', metadata: meta(name, namespace, { labels: extra.labels || {} }),
  spec: { replicas: extra.replicas ?? 1, selector: { matchLabels: labels }, template: { metadata: { labels }, spec: { containers: [{ name: extra.container || 'app', image }] } } },
  status: { replicas: extra.replicas ?? 1, readyReplicas: extra.ready ?? (extra.replicas ?? 1), updatedReplicas: extra.replicas ?? 1 },
});

export const rs = (name, namespace, deployment) => ({ apiVersion: 'apps/v1', kind: 'ReplicaSet', metadata: meta(name, namespace, { ownerReferences: [{ kind: 'Deployment', name: deployment, controller: true }] }) });
export const svc = (name, namespace, selector, ports) => ({ apiVersion: 'v1', kind: 'Service', metadata: meta(name, namespace), spec: { selector, clusterIP: '10.96.0.10', ports } });
export const sa = (name, namespace) => ({ apiVersion: 'v1', kind: 'ServiceAccount', metadata: meta(name, namespace) });
const istio = (kind, group, name, namespace, spec, extra = {}) => ({ apiVersion: `${group}/v1`, kind, metadata: meta(name, namespace, extra), spec });
export const vs = (name, namespace, spec) => istio('VirtualService', 'networking.istio.io', name, namespace, spec);
export const dr = (name, namespace, spec) => istio('DestinationRule', 'networking.istio.io', name, namespace, spec);
export const pa = (name, namespace, spec) => istio('PeerAuthentication', 'security.istio.io', name, namespace, spec);
export const ap = (name, namespace, spec, extra) => istio('AuthorizationPolicy', 'security.istio.io', name, namespace, spec, extra);
export const ra = (name, namespace, spec) => istio('RequestAuthentication', 'security.istio.io', name, namespace, spec);
export const gw = (name, namespace, spec) => istio('Gateway', 'networking.istio.io', name, namespace, spec);

// mesh: the synthetic snapshot.
export function mesh() {
  uid = 0;
  const shop = { 'istio-injection': 'enabled' };
  return {
    missing: {},
    meshConfig: { trustDomain: 'cluster.local', rootNamespace: 'istio-system' },
    namespaces: [ns('istio-system'), ns('shop', shop), ns('tools'), ns('twice', { 'istio-injection': 'enabled', 'istio.io/rev': 'canary' }), ns('lost', { 'istio.io/rev': 'canary' })],
    deployments: [
      deploy('istiod', 'istio-system', { app: 'istiod', istio: 'pilot' }, 'docker.io/istio/pilot:1.24.2', { labels: { app: 'istiod' }, container: 'discovery' }),
      deploy('web', 'shop', { app: 'web' }), deploy('cart-v1', 'shop', { app: 'cart', version: 'v1' }), deploy('cart-v2', 'shop', { app: 'cart', version: 'v2' }),
      deploy('legacy', 'shop', { app: 'legacy' }), deploy('old', 'shop', { app: 'old' }), deploy('curl', 'tools', { app: 'curl' }),
    ],
    replicasets: [rs('web-5f7', 'shop', 'web'), rs('cart-v1-6a8', 'shop', 'cart-v1'), rs('cart-v2-7b9', 'shop', 'cart-v2'), rs('legacy-8c1', 'shop', 'legacy'), rs('old-9d2', 'shop', 'old'), rs('curl-1e3', 'tools', 'curl')],
    statefulsets: [], daemonsets: [],
    pods: [
      pod('istiod-1', 'istio-system', { labels: { app: 'istiod' }, proxy: null }),
      pod('web-5f7-a', 'shop', { labels: { app: 'web', 'pod-template-hash': '5f7' }, owner: 'web-5f7', sa: 'web', ip: '10.0.1.1' }),
      pod('cart-v1-6a8-a', 'shop', { labels: { app: 'cart', version: 'v1', 'pod-template-hash': '6a8' }, owner: 'cart-v1-6a8', sa: 'cart', ip: '10.0.1.2' }),
      pod('cart-v2-7b9-a', 'shop', { labels: { app: 'cart', version: 'v2', 'pod-template-hash': '7b9' }, owner: 'cart-v2-7b9', sa: 'cart', ip: '10.0.1.3' }),
      pod('legacy-8c1-a', 'shop', { labels: { app: 'legacy', 'pod-template-hash': '8c1' }, owner: 'legacy-8c1', proxy: null }),
      pod('old-9d2-a', 'shop', { labels: { app: 'old', 'pod-template-hash': '9d2' }, owner: 'old-9d2', proxy: '1.23.0' }),
      pod('curl-1e3-a', 'tools', { labels: { app: 'curl', 'pod-template-hash': '1e3' }, owner: 'curl-1e3', proxy: null, sa: 'curl' }),
    ],
    services: [
      svc('web', 'shop', { app: 'web' }, [{ name: 'http', port: 80, targetPort: 8080 }]),
      svc('cart', 'shop', { app: 'cart' }, [{ name: 'api', port: 8080, targetPort: 8080 }]),
      svc('istiod', 'istio-system', { app: 'istiod' }, [{ name: 'grpc-xds', port: 15010 }]),
    ],
    serviceaccounts: [sa('web', 'shop'), sa('cart', 'shop'), sa('default', 'shop'), sa('curl', 'tools')],
    virtualservices: [
      vs('cart', 'shop', { hosts: ['cart'], http: [{ route: [{ destination: { host: 'cart', subset: 'v1' }, weight: 90 }, { destination: { host: 'cart', subset: 'v2' }, weight: 10 }] }, { match: [{ uri: { prefix: '/v3' } }], route: [{ destination: { host: 'cart', subset: 'v3' } }] }] }),
      { ...vs('cart-again', 'shop', { hosts: ['cart.shop.svc.cluster.local'], http: [{ route: [{ destination: { host: 'cart' } }] }] }), metadata: { name: 'cart-again', namespace: 'shop', uid: 'u-again', creationTimestamp: '2026-01-11T10:00:00Z' } },
      vs('web', 'shop', { hosts: ['web'], http: [{ route: [{ destination: { host: 'web' } }], fault: { abort: { httpStatus: 503, percentage: { value: 10 } } } }, { match: [{ uri: { prefix: '/api' } }], route: [{ destination: { host: 'nowhere' } }] }] }),
      vs('edge', 'shop', { hosts: ['shop.example.com'], gateways: ['ingress'], http: [{ route: [{ destination: { host: 'web' } }] }] }),
    ],
    destinationrules: [
      dr('cart', 'shop', { host: 'cart', trafficPolicy: { loadBalancer: { simple: 'ROUND_ROBIN' }, outlierDetection: { consecutive5xxErrors: 3, baseEjectionTime: '1m' } }, subsets: [{ name: 'v1', labels: { version: 'v1' } }, { name: 'v2', labels: { version: 'v2' } }, { name: 'v4', labels: { version: 'v4' } }] }),
      dr('web', 'shop', { host: 'web', trafficPolicy: { tls: { mode: 'DISABLE' } } }),
    ],
    gateways: [gw('ingress', 'shop', { selector: { istio: 'ingressgateway' }, servers: [{ port: { number: 80, name: 'http', protocol: 'HTTP' }, hosts: ['shop.example.com'] }] })],
    serviceentries: [], sidecars: [], telemetries: [],
    peerauthentications: [pa('default', 'shop', { mtls: { mode: 'STRICT' } })],
    authorizationpolicies: [
      ap('cart-allow', 'shop', { selector: { matchLabels: { app: 'cart' } }, rules: [{ from: [{ source: { principals: ['cluster.local/ns/shop/sa/web', 'cluster.local/ns/shop/sa/ghost'] } }] }, { from: [{ source: { namespaces: ['tools', 'typo'] } }], to: [{ operation: { methods: ['GET'] } }] }] }),
      ap('nobody', 'shop', { selector: { matchLabels: { app: 'nothing' } }, rules: [{}] }),
      ap('trial', 'shop', { selector: { matchLabels: { app: 'web' } }, action: 'DENY', rules: [{ to: [{ operation: { paths: ['/admin*'] } }] }] }, { annotations: { 'istio.io/dry-run': 'true' } }),
    ],
    requestauthentications: [ra('jwt', 'shop', { selector: { matchLabels: { app: 'web' } }, jwtRules: [{ issuer: 'https://issuer.example.com' }] })],
    k8sgateways: [], httproutes: [], grpcroutes: [], gatewayclasses: [], webhooks: [],
  };
}

// promText: an Envoy's statistics in Prometheus' text, with requests from
// web to cart (v1 and v2) and from curl (no proxy) to cart.
export function promText({ v1 = 100, v2 = 10, v2err = 0, plain = 0 } = {}) {
  const l = (o) => Object.entries(o).map(([k, v]) => `${k}="${v}"`).join(',');
  const base = { reporter: 'destination', source_workload: 'web', source_workload_namespace: 'shop', destination_service: 'cart.shop.svc.cluster.local', destination_service_name: 'cart', destination_service_namespace: 'shop', destination_workload_namespace: 'shop', connection_security_policy: 'mutual_tls', response_flags: '-' };
  return [
    '# TYPE istio_requests_total counter',
    `istio_requests_total{${l({ ...base, destination_workload: 'cart-v1', destination_version: 'v1', response_code: '200' })}} ${v1}`,
    `istio_requests_total{${l({ ...base, destination_workload: 'cart-v2', destination_version: 'v2', response_code: '200' })}} ${v2}`,
    `istio_requests_total{${l({ ...base, destination_workload: 'cart-v2', destination_version: 'v2', response_code: '503', response_flags: 'URX' })}} ${v2err}`,
    `istio_requests_total{${l({ ...base, source_workload: 'unknown', source_workload_namespace: 'unknown', destination_workload: 'cart-v1', destination_version: 'v1', response_code: '200', connection_security_policy: 'none' })}} ${plain}`,
    `istio_requests_total{${l({ ...base, reporter: 'source', destination_workload: 'cart-v1', destination_version: 'v1', response_code: '200' })}} ${v1}`,
    'envoy_cluster_manager_cds_update_success{} 12',
    'envoy_cluster_manager_cds_update_rejected{} 0',
    'envoy_listener_manager_lds_update_success{} 12',
    'envoy_listener_manager_lds_update_rejected{} 1',
    'envoy_cluster_manager_cds_update_time{} 1767000000000',
    'envoy_server_uptime{} 3600',
    'envoy_server_state{} 0',
    'istio_agent_cert_expiry_seconds 80000',
    'istio_build{component="proxy",tag="1.24.2"} 1',
    'envoy_http_rbac{authz_enforce_result="allowed",http_conn_manager_prefix="inbound_0.0.0.0_8080"} 40',
    'envoy_http_rbac{authz_enforce_result="denied",http_conn_manager_prefix="inbound_0.0.0.0_8080"} 3',
    'envoy_http_rbac{authz_dry_run_action="deny",authz_dry_run_result="denied",http_conn_manager_prefix="inbound_0.0.0.0_8080"} 2',
    '',
  ].join('\n');
}

// configDump: a small Envoy config_dump, with a key and a certificate that
// must never show.
export const configDump = () => ({
  configs: [
    { '@type': 'type.googleapis.com/envoy.admin.v3.BootstrapConfigDump', bootstrap: { node: { id: 'sidecar~10.0.1.1~web-5f7-a.shop~shop.svc.cluster.local' } } },
    { '@type': 'type.googleapis.com/envoy.admin.v3.ClustersConfigDump', dynamic_active_clusters: [{ cluster: { name: 'outbound|8080|v1|cart.shop.svc.cluster.local', type: 'EDS', lb_policy: 'ROUND_ROBIN', transport_socket_matches: [{ name: 'tlsMode-istio' }, { name: 'tlsMode-disabled' }], outlier_detection: { consecutive_5xx: 3 } } }] },
    { '@type': 'type.googleapis.com/envoy.admin.v3.ListenersConfigDump', dynamic_listeners: [{ name: '0.0.0.0_8080', active_state: { listener: { name: '0.0.0.0_8080', address: { socket_address: { address: '0.0.0.0', port_value: 8080 } }, traffic_direction: 'OUTBOUND', filter_chains: [{ filters: [{ name: 'envoy.filters.network.http_connection_manager', typed_config: { rds: { route_config_name: '8080' } } }] }] } } }] },
    { '@type': 'type.googleapis.com/envoy.admin.v3.RoutesConfigDump', dynamic_route_configs: [{ route_config: { name: '8080', virtual_hosts: [{ name: 'cart.shop.svc.cluster.local:8080', domains: ['cart.shop.svc.cluster.local', 'cart', 'cart.shop'], routes: [{ match: { prefix: '/' }, route: { weighted_clusters: { clusters: [{ name: 'outbound|8080|v1|cart.shop.svc.cluster.local', weight: 90 }, { name: 'outbound|8080|v2|cart.shop.svc.cluster.local', weight: 10 }] }, timeout: '0s' } }] }] } }] },
    { '@type': 'type.googleapis.com/envoy.admin.v3.EndpointsConfigDump', dynamic_endpoint_configs: [{ endpoint_config: { cluster_name: 'outbound|8080|v1|cart.shop.svc.cluster.local', endpoints: [{ locality: { zone: 'zone-a' }, lb_endpoints: [{ endpoint: { address: { socket_address: { address: '10.0.1.2', port_value: 8080 } } }, health_status: 'HEALTHY' }] }] } }] },
    { '@type': 'type.googleapis.com/envoy.admin.v3.SecretsConfigDump', dynamic_active_secrets: [{ name: 'default', last_updated: '2026-01-10T10:00:00Z', secret: { name: 'default', tls_certificate: { certificate_chain: { inline_bytes: 'LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tU0VDUkVUQ0VSVA==' }, private_key: { inline_bytes: 'U0VDUkVUS0VZ' } } } }, { name: 'ROOTCA', secret: { validation_context: { trusted_ca: { inline_bytes: 'Uk9PVENBU0VDUkVU' } } } }] },
  ],
});
