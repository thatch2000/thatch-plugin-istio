// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// The Istio plugin's code, which Thatch runs in a frame of its own: no
// network, the cluster only through Thatch, and only as far as the
// manifest's permissions, which the person granted, allow.
//
// views.*    the perspective's pages, and the Mesh and Proxy tabs of
//            Kubernetes objects' pages
// values.*   columns: how a namespace, a workload, a pod is in the mesh
// steps.*    the forms of the actions (their ask steps' schemaFrom)

import { arr, nameOf, nsOf, obj } from './k8s.js';
import { controlPlane, namespaceMode, podProxy, workloads as workloadsOf, workloadState } from './mesh.js';
import { cached } from './load.js';
import { overview } from './views/overview.js';
import { validation } from './views/validation.js';
import { servicesPage, serviceTab } from './views/services.js';
import { graph } from './views/graph.js';
import { namespaceTab, proxiesPage, proxyTab, workloadTab } from './views/proxies.js';
import { steps } from './steps.js';

export { steps };

export const views = {
  overview, validation, services: servicesPage, graph, proxies: proxiesPage,
  proxy: proxyTab, workload: workloadTab, namespace: namespaceTab, service: serviceTab,
};

export const values = {
  // mesh: a namespace's way into the mesh.
  async mesh(ns, ctx, api = globalThis.thatch) {
    const snap = await cached(api, 15000);
    const m = namespaceMode(ns, controlPlane(snap));
    if (m.mode === 'sidecar') return { text: m.revision && m.revision !== 'default' ? `sidecar · ${m.revision}` : 'sidecar', tone: m.unknownRevision || m.conflict ? 'warn' : 'good', title: m.label };
    if (m.mode === 'ambient') return { text: 'ambient', tone: 'good', title: m.label };
    if (m.mode === 'off') return { text: 'opted out', tone: 'off' };
    return '';
  },
  // proxy: a pod's proxy and its version.
  proxy(pod) {
    const p = podProxy(pod);
    if (p.kind === 'sidecar') return { text: p.version || 'sidecar', tone: p.ready ? 'good' : 'warn', title: `revision ${p.revision}${p.native ? ', native sidecar' : ''}` };
    if (p.kind === 'ambient') return { text: 'ambient', tone: 'good' };
    return '';
  },
  // workload: a workload's pods with their proxies.
  async workload(o, ctx, api = globalThis.thatch) {
    const snap = await cached(api, 15000);
    const cp = controlPlane(snap);
    const w = workloadsOf(snap, cp).find((x) => x.kind === o.kind && x.namespace === nsOf(o) && x.name === nameOf(o));
    if (!w) return '';
    const s = workloadState(w);
    if (!w.proxied && !w.ambient && !w.missing.length) return '';
    return { text: s.label, tone: s.tone, title: s.text };
  },
  // routes: a VirtualService's first route's destinations, with weights.
  routes(vs) {
    const r = arr(obj(vs.spec).http)[0];
    if (!r) return '';
    const ds = arr(r.route).map((d) => `${obj(d.destination).subset || String(obj(d.destination).host || '').split('.')[0]}${d.weight != null ? ` ${d.weight}` : ''}`);
    return { text: ds.join(' · '), tone: r.fault ? 'warn' : undefined, title: r.fault ? 'with a fault' : undefined };
  },
};
