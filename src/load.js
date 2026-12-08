// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// load reads the snapshot the rest works on: the objects of the mesh,
// listed through the window (api.json), with the person's rights and the
// plugin's granted permissions. A list the person may not read, or that
// the cluster does not serve, is empty, and said in snap.missing. Never a
// Secret.

import { arr } from './k8s.js';

const NET = '/apis/networking.istio.io/v1';
const SEC = '/apis/security.istio.io/v1';
const TEL = '/apis/telemetry.istio.io/v1';
const GW = '/apis/gateway.networking.k8s.io/v1';

// SOURCES: snapshot key → [path, apiVersion, kind]. Each is listed across
// all namespaces.
export const SOURCES = {
  namespaces: ['/api/v1/namespaces', 'v1', 'Namespace'],
  pods: ['/api/v1/pods', 'v1', 'Pod'],
  services: ['/api/v1/services', 'v1', 'Service'],
  serviceaccounts: ['/api/v1/serviceaccounts', 'v1', 'ServiceAccount'],
  deployments: ['/apis/apps/v1/deployments', 'apps/v1', 'Deployment'],
  statefulsets: ['/apis/apps/v1/statefulsets', 'apps/v1', 'StatefulSet'],
  daemonsets: ['/apis/apps/v1/daemonsets', 'apps/v1', 'DaemonSet'],
  replicasets: ['/apis/apps/v1/replicasets', 'apps/v1', 'ReplicaSet'],
  virtualservices: [`${NET}/virtualservices`, 'networking.istio.io/v1', 'VirtualService'],
  destinationrules: [`${NET}/destinationrules`, 'networking.istio.io/v1', 'DestinationRule'],
  gateways: [`${NET}/gateways`, 'networking.istio.io/v1', 'Gateway'],
  serviceentries: [`${NET}/serviceentries`, 'networking.istio.io/v1', 'ServiceEntry'],
  sidecars: [`${NET}/sidecars`, 'networking.istio.io/v1', 'Sidecar'],
  peerauthentications: [`${SEC}/peerauthentications`, 'security.istio.io/v1', 'PeerAuthentication'],
  authorizationpolicies: [`${SEC}/authorizationpolicies`, 'security.istio.io/v1', 'AuthorizationPolicy'],
  requestauthentications: [`${SEC}/requestauthentications`, 'security.istio.io/v1', 'RequestAuthentication'],
  telemetries: [`${TEL}/telemetries`, 'telemetry.istio.io/v1', 'Telemetry'],
  k8sgateways: [`${GW}/gateways`, 'gateway.networking.k8s.io/v1', 'Gateway'],
  httproutes: [`${GW}/httproutes`, 'gateway.networking.k8s.io/v1', 'HTTPRoute'],
  grpcroutes: [`${GW}/grpcroutes`, 'gateway.networking.k8s.io/v1', 'GRPCRoute'],
  gatewayclasses: [`${GW}/gatewayclasses`, 'gateway.networking.k8s.io/v1', 'GatewayClass'],
  webhooks: ['/apis/admissionregistration.k8s.io/v1/mutatingwebhookconfigurations', 'admissionregistration.k8s.io/v1', 'MutatingWebhookConfiguration'],
};

// meshConfigOf reads the few fields of Istio's mesh config (the istio
// ConfigMap's "mesh", YAML) that the plugin needs, without a YAML parser:
// top-level scalars and outboundTrafficPolicy.mode.
export function meshConfigOf(text) {
  const t = String(text || '');
  const top = (k) => { const m = new RegExp(`^${k}:\\s*"?([^"\\n#]+?)"?\\s*$`, 'm').exec(t); return m ? m[1].trim() : undefined; };
  const out = {};
  for (const k of ['trustDomain', 'rootNamespace', 'enableAutoMtls', 'accessLogFile', 'ingressClass']) { const v = top(k); if (v !== undefined) out[k] = v; }
  const otp = /^outboundTrafficPolicy:\s*\n\s+mode:\s*(\w+)/m.exec(t);
  if (otp) out.outboundTrafficPolicy = otp[1];
  const al = /^trustDomainAliases:[ \t]*\n((?:[ \t]*-[ \t]*.+\n?)+)/m.exec(t);
  if (al) out.trustDomainAliases = [...al[1].matchAll(/-\s*"?([^"\n]+?)"?\s*$/gm)].map((m) => m[1]);
  return out;
}

// load lists every source; ns is not used for the reads (validation looks
// across namespaces) but kept for a later, narrower read.
export async function load(api, { only } = {}) {
  const keys = only || Object.keys(SOURCES);
  const snap = { missing: {}, at: Date.now() };
  await Promise.all(keys.map(async (k) => {
    const [path, apiVersion, kind] = SOURCES[k];
    try {
      const r = await api.json(path);
      snap[k] = arr(r && r.items).map((o) => ({ apiVersion, kind, ...o }));
    } catch (e) {
      snap[k] = [];
      snap.missing[k] = e.status === 403 ? 'not allowed' : e.status === 404 ? 'not served' : (e.message || 'failed');
    }
  }));
  if (!only || only.includes('meshConfig')) snap.meshConfig = await meshConfig(api, snap);
  return snap;
}

// meshConfig reads the istio ConfigMap of the namespace istiod runs in.
export async function meshConfig(api, snap) {
  const ns = arr(snap.deployments).find((d) => (d.metadata.labels || {}).app === 'istiod');
  const where = ns ? ns.metadata.namespace : 'istio-system';
  try {
    const cm = await api.json(`/api/v1/namespaces/${encodeURIComponent(where)}/configmaps/istio`);
    return meshConfigOf(cm && cm.data && cm.data.mesh);
  } catch {
    return {};
  }
}

// cached: one snapshot per frame for a few seconds, so that a page's
// parts read the cluster once.
let last = null;
export function cached(api, maxAge = 8000) {
  if (last && Date.now() - last.at < maxAge) return last.p;
  const p = load(api);
  last = { at: Date.now(), p };
  p.catch(() => { last = null; });
  return p;
}
export const forget = () => { last = null; };
