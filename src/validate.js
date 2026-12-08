// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// The mesh's validation, as istioctl analyze does it, worked out of the
// objects in the plugin's frame. Each finding has a code (istioctl's
// IST0xxx where the check is the same, MESH0xx where it is ours), a
// severity, a title, what it means and what to do, the objects it is
// about, and a fix where one is clear: an action on an object, or a
// flow.
//
//   { code, severity: error | warning | info, title, text, namespace,
//     objects: [{ group, kind, namespace, name }], fix?: { label, action?,
//     flow?, target? } }

import {
  arr, fqdn, GROUP, hostMatches, istioSelector, labelsOf, matches, nameOf, nsOf, obj, PROTOCOLS, protocolOf, refOf, serviceHost, shortHost, visibleFrom,
} from './k8s.js';
import { controlPlane, inMesh, mtls as mtlsOf, namespaceMode, podProxy, workloads as workloadsOf } from './mesh.js';
import { destinations, drFor, meshVs, podsOf, policyApplies, subsetPods, vsHosts } from './services.js';

const SEV = { error: 0, warning: 1, info: 2 };

const wref = (w) => ({ group: GROUP[w.kind] ?? 'apps', kind: w.kind, namespace: w.namespace, name: w.name });

// validate: every finding of a snapshot, most severe first.
export function validate(snap, { traffic = null } = {}) {
  const cp = controlPlane(snap);
  const out = [];
  const add = (f) => out.push({ objects: [], ...f, namespace: f.namespace ?? (f.objects && f.objects[0] ? f.objects[0].namespace : '') });
  const nsObjs = arr(snap.namespaces);
  const nsNames = new Set(nsObjs.map(nameOf));
  const nsm = new Map(nsObjs.map((n) => [nameOf(n), namespaceMode(n, cp)]));
  const svcs = arr(snap.services);
  const svcHosts = new Map(svcs.map((s) => [serviceHost(s), s]));
  const seHosts = arr(snap.serviceentries).flatMap((se) => arr(obj(se.spec).hosts).map((h) => ({ host: fqdn(h, nsOf(se)), se })));
  const knownHost = (h, fromNs) => svcHosts.has(h) || seHosts.some((x) => visibleFrom(x.se, fromNs) && (hostMatches(x.host, h) || hostMatches(h, x.host)))
    || (h.includes('*') && [...svcHosts.keys()].some((k) => hostMatches(h, k)));
  const pods = arr(snap.pods).filter((p) => !['Succeeded', 'Failed'].includes(obj(p.status).phase));
  const ws = workloadsOf(snap, cp);
  const tls = mtlsOf(snap, cp);
  const drs = arr(snap.destinationrules);
  const gwNames = new Set(arr(snap.gateways).map((g) => `${nsOf(g)}/${nameOf(g)}`));

  // ---------------------------------------------------------- control plane
  if (!cp.revisions.length && (arr(snap.virtualservices).length || arr(snap.peerauthentications).length || ws.some((w) => w.proxied))) {
    add({ code: 'MESH011', severity: 'error', title: 'No istiod found', text: 'The cluster has Istio’s objects and proxies, but no istiod deployment Thatch may read. Without it no proxy gets new configuration or certificates.', namespace: cp.rootNamespace });
  }
  for (const r of cp.revisions) {
    if (r.tone === 'bad' || r.tone === 'warn') {
      add({ code: 'MESH011', severity: r.tone === 'bad' ? 'error' : 'warning', title: `istiod ${r.name} is ${r.ready ? 'not fully' : 'not'} ready (${r.ready}/${r.replicas})`,
        text: 'Proxies keep their last configuration, but get no new one, and new pods get no certificate, until istiod is ready.', objects: [{ group: 'apps', kind: 'Deployment', namespace: r.namespace, name: r.deployment }] });
    }
  }

  // ---------------------------------------------------------- namespaces
  for (const n of nsObjs) {
    const m = nsm.get(nameOf(n));
    const r = refOf('Namespace', n);
    if (m.conflict) {
      add({ code: 'IST0123', severity: 'warning', title: `${nameOf(n)} has more than one injection label`, objects: [r], namespace: nameOf(n),
        text: `It has ${['istio-injection', 'istio.io/rev', 'istio.io/dataplane-mode'].filter((k) => labelsOf(n)[k]).map((k) => `${k}=${labelsOf(n)[k]}`).join(' and ')}. istio-injection wins over istio.io/rev, so the revision label is ignored; ambient and sidecar together leave pods half in each. Keep one.`,
        fix: { label: 'Set how it is in the mesh', flow: 'join-mesh' } });
    }
    if (m.unknownRevision) {
      add({ code: 'MESH001', severity: 'error', title: `${nameOf(n)} asks for revision ${labelsOf(n)['istio.io/rev']}, which is not there`, objects: [r], namespace: nameOf(n),
        text: `No istiod revision and no tag is called ${labelsOf(n)['istio.io/rev']} (there are ${cp.revisions.map((x) => x.name).join(', ') || 'none'}${cp.tags.size ? `; tags ${[...cp.tags.keys()].join(', ')}` : ''}). New pods start without a proxy, or not at all when the webhook fails closed.`,
        fix: { label: 'Switch it to a revision that is there', flow: 'revision-upgrade' } });
    }
    if (m.mode === 'ambient' && !cp.ztunnel) {
      add({ code: 'MESH011', severity: 'error', title: `${nameOf(n)} is ambient, but there is no ztunnel`, objects: [r], namespace: nameOf(n),
        text: 'Ambient pods have their traffic carried by ztunnel, a DaemonSet on every node. Without it their traffic is not in the mesh: no mTLS and no policy.' });
    }
    if (m.waypoint && !arr(snap.k8sgateways).some((g) => nameOf(g) === m.waypoint && nsOf(g) === nameOf(n))) {
      add({ code: 'IST0101', severity: 'error', title: `${nameOf(n)} uses the waypoint ${m.waypoint}, which is not there`, objects: [r], namespace: nameOf(n),
        text: 'istio.io/use-waypoint names a Gateway of class istio-waypoint in the namespace. Without it, L7 policies and routes of its services do nothing.' });
    }
  }

  // ---------------------------------------------------------- workloads
  for (const w of ws) {
    if (w.missing.length) {
      add({ code: 'IST0103', severity: 'warning', title: `${w.name}: ${w.missing.length} of ${w.pods.length} pods have no proxy`, objects: [wref(w)], namespace: w.namespace,
        text: `${w.namespace} is in the mesh (${nsm.get(w.namespace) ? nsm.get(w.namespace).label : ''}), but these pods started before it was, or the webhook could not reach istiod: they have no sidecar, so they send and take plain text, and STRICT mTLS shuts them out. A rollout restart gives them one.`,
        fix: ['Deployment', 'StatefulSet', 'DaemonSet'].includes(w.kind) ? { label: 'Restart to get the proxy', action: 'restart-for-proxy', target: wref(w) } : null });
    }
    if (w.outdated.length) {
      const o = w.outdated[0];
      add({ code: 'IST0158', severity: 'warning', title: `${w.name}: ${w.outdated.length} proxies older than their istiod`, objects: [wref(w)], namespace: w.namespace,
        text: o.gone ? `Its proxies were injected by revision ${o.revision}, which is gone. They keep running, but get configuration from a control plane of another version.`
          : `Its proxies run ${o.proxy.version}, istiod ${o.revision} is ${o.want}. A proxy gets its version when its pod starts: restart the workload after an upgrade. Istio supports proxies at most two minor versions behind.`,
        fix: ['Deployment', 'StatefulSet', 'DaemonSet'].includes(w.kind) ? { label: 'Restart to get the new proxy', action: 'restart-for-proxy', target: wref(w) } : null });
    }
  }

  // ---------------------------------------------------------- services
  for (const s of svcs) {
    const m = nsm.get(nsOf(s));
    if (!m || !inMesh(m)) continue;
    const bad = arr(obj(s.spec).ports).filter((p) => !protocolOf(p) && !p.appProtocol);
    if (bad.length && podsOf(s, pods).length) {
      add({ code: 'IST0118', severity: 'info', title: `${nameOf(s)}: ${bad.length === 1 ? 'a port' : `${bad.length} ports`} without a protocol`, objects: [refOf('Service', s)],
        text: `Port ${bad.map((p) => `${p.port}${p.name ? ` (${p.name})` : ''}`).join(', ')} ${bad.length === 1 ? 'has' : 'have'} no name of the form <protocol>[-suffix] (${PROTOCOLS.slice(0, 6).join(', ')}, …) and no appProtocol. Istio sniffs the protocol then, which delays the first bytes of server-first protocols (MySQL, SMTP), and may treat HTTP as TCP: no routes, retries or HTTP metrics.`,
        fix: { label: 'Name its ports', action: 'svc-name-ports', target: refOf('Service', s) } });
    }
  }

  // ---------------------------------------------------------- virtual services
  const meshHosts = new Map();
  for (const vs of arr(snap.virtualservices)) {
    const ns = nsOf(vs);
    const r = refOf('VirtualService', vs);
    const spec = obj(vs.spec);
    for (const g of arr(spec.gateways)) {
      if (g === 'mesh') continue;
      const key = g.includes('/') ? g : `${ns}/${g}`;
      if (!gwNames.has(key)) add({ code: 'IST0101', severity: 'error', title: `${nameOf(vs)} names the gateway ${g}, which is not there`, objects: [r], text: `No Istio Gateway ${key}: the routes meant for it are not served anywhere. A gateway in another namespace is named namespace/name.` });
    }
    if (meshVs(vs)) {
      for (const h of vsHosts(vs)) {
        const vis = arr(spec.exportTo).length ? arr(spec.exportTo).join(',') : '*';
        const k = `${h}|${vis === '.' ? ns : vis}`;
        if (!meshHosts.has(k)) meshHosts.set(k, []);
        meshHosts.get(k).push(vs);
      }
    }
    for (const kind of ['http', 'tcp', 'tls']) {
      const rules = arr(spec[kind]);
      rules.forEach((route, i) => {
        const ds = destinations(route, ns);
        for (const d of ds) {
          if (!knownHost(d.host, ns)) {
            add({ code: 'IST0101', severity: 'error', title: `${nameOf(vs)} sends to ${shortHost(d.host)}, which is not there`, objects: [r],
              text: `No Service and no ServiceEntry has the host ${d.host}. Requests that take this route get 503 (no healthy upstream). Short names are read in the VirtualService’s namespace (${ns}).` });
            continue;
          }
          if (d.subset) {
            const dr = drFor(d.host, drs, { clientNs: ns, serviceNs: svcHosts.has(d.host) ? nsOf(svcHosts.get(d.host)) : ns, rootNs: cp.rootNamespace });
            const has = dr && arr(obj(dr.spec).subsets).some((x) => x.name === d.subset);
            if (!has) {
              add({ code: 'IST0101', severity: 'error', title: `${nameOf(vs)} sends to the subset ${d.subset} of ${shortHost(d.host)}, which is not defined`, objects: dr ? [r, refOf('DestinationRule', dr)] : [r],
                text: `${dr ? `The DestinationRule ${nameOf(dr)} has no subset ${d.subset}` : `No DestinationRule for ${shortHost(d.host)} defines subsets`}. Requests that take this route fail with 503 (NR, no route). Define the subset by the pods’ labels, e.g. version.`,
                fix: svcHosts.has(d.host) ? { label: 'Define the subsets (canary)', flow: 'canary' } : null });
            }
          }
        }
        if (kind === 'http' && ds.length > 1) {
          const sum = ds.reduce((a, d) => a + (Number(d.weight) || 0), 0);
          if (sum !== 100) add({ code: 'MESH009', severity: 'error', title: `${nameOf(vs)}: weights add up to ${sum}, not 100`, objects: [r], text: `Route ${i + 1} splits its requests ${ds.map((d) => `${d.subset || shortHost(d.host)} ${d.weight}`).join(' / ')}. Istio refuses or normalises it; say it in percent.` });
        }
        if (kind === 'http' && route.fault && (route.fault.abort || route.fault.delay)) {
          add({ code: 'MESH012', severity: 'info', title: `${nameOf(vs)} injects faults`, objects: [r], text: `Route ${i + 1} ${route.fault.abort ? `aborts ${pctOf(route.fault.abort)} of requests with ${route.fault.abort.httpStatus || route.fault.abort.grpcStatus}` : ''}${route.fault.abort && route.fault.delay ? ' and ' : ''}${route.fault.delay ? `delays ${pctOf(route.fault.delay)} by ${route.fault.delay.fixedDelay || ''}` : ''}. Meant for an experiment: remove it when it is over.`,
            fix: { label: 'Remove the fault', action: 'vs-remove-fault', target: r } });
        }
      });
      // A rule that matches everything hides the rules after it.
      if (kind === 'http') {
        const catchAll = rules.findIndex((x) => !arr(x.match).length);
        if (catchAll >= 0 && catchAll < rules.length - 1) {
          add({ code: 'IST0130', severity: 'error', title: `${nameOf(vs)}: route ${catchAll + 2}${rules.length - catchAll > 2 ? ` to ${rules.length}` : ''} can never be reached`, objects: [r],
            text: `Route ${catchAll + 1} has no match, so it takes every request, and Istio tries routes in order: the ${rules.length - catchAll - 1 === 1 ? 'route' : 'routes'} after it never get one. Move the route without a match to the end.` });
        }
        const seen = new Map();
        rules.forEach((x, i) => {
          for (const mm of arr(x.match)) {
            const k = JSON.stringify({ ...mm, name: undefined });
            if (seen.has(k) && seen.get(k) !== i) add({ code: 'IST0131', severity: 'info', title: `${nameOf(vs)}: a match of route ${i + 1} repeats one of route ${seen.get(k) + 1}`, objects: [r], text: 'The earlier route takes these requests already, so this match does nothing.' });
            else seen.set(k, i);
          }
        });
      }
    }
  }
  for (const [k, list] of meshHosts) {
    if (list.length < 2) continue;
    const host = k.split('|')[0];
    add({ code: 'IST0109', severity: 'error', title: `${list.length} VirtualServices route ${shortHost(host)} for the mesh`, objects: list.map((v) => refOf('VirtualService', v)), namespace: nsOf(list[0]),
      text: `${list.map(nameOf).join(', ')} all name ${host} for sidecars. Istio does not merge them: only the oldest counts, and the others are ignored without a word. Merge their routes into one, or use delegate.` });
  }

  // ---------------------------------------------------------- destination rules
  for (const dr of drs) {
    const ns = nsOf(dr);
    const r = refOf('DestinationRule', dr);
    const host = fqdn(obj(dr.spec).host, ns);
    const svc = svcHosts.get(host);
    if (!knownHost(host, ns)) {
      add({ code: 'IST0174', severity: 'warning', title: `${nameOf(dr)}: its host ${shortHost(host)} is not known`, objects: [r], text: `No Service or ServiceEntry has the host ${host}, so the rule applies to nothing. Short names are read in the rule’s namespace (${ns}).` });
    }
    if (svc) {
      const ps = podsOf(svc, pods);
      for (const sub of arr(obj(dr.spec).subsets)) {
        if (!subsetPods(sub, ps).length) {
          add({ code: 'IST0173', severity: 'warning', title: `${nameOf(dr)}: subset ${sub.name} selects no pod`, objects: [r, refOf('Service', svc)],
            text: `No pod of ${nameOf(svc)} has ${Object.entries(obj(sub.labels)).map(([k, v]) => `${k}=${v}`).join(', ')}. A route to this subset gets 503 (no healthy upstream). ${[...new Set(ps.map((p) => labelsOf(p).version).filter(Boolean))].length ? `Its pods have version ${[...new Set(ps.map((p) => labelsOf(p).version).filter(Boolean))].join(', ')}.` : ''}` });
        }
      }
      // DISABLE towards STRICT pods
      const tlsMode = obj(obj(obj(dr.spec).trafficPolicy).tls).mode;
      if (tlsMode === 'DISABLE' && ps.some((p) => podProxy(p).kind === 'sidecar' && tls.forPod(p).mode === 'STRICT')) {
        add({ code: 'MESH007', severity: 'error', title: `${nameOf(dr)} turns mTLS off towards STRICT pods`, objects: [r, ...(tls.forPod(ps[0]).source ? [refOf('PeerAuthentication', tls.forPod(ps[0]).source)] : [])],
          text: `Clients send plain text to ${nameOf(svc)} (tls.mode DISABLE), but its pods take only mTLS (STRICT): every request fails with 503 and “upstream connect error … connection reset”. Remove tls.mode or set ISTIO_MUTUAL.` });
      }
    }
    for (const [lvl, t] of [['', obj(obj(dr.spec).trafficPolicy).tls], ...arr(obj(obj(dr.spec).trafficPolicy).portLevelSettings).map((p) => [` port ${obj(p.port).number}`, obj(p.tls)])]) {
      const tt = obj(t);
      if ((tt.mode === 'SIMPLE' || tt.mode === 'MUTUAL') && !tt.caCertificates && !tt.credentialName && !tt.insecureSkipVerify) {
        add({ code: lvl ? 'IST0129' : 'IST0128', severity: 'warning', title: `${nameOf(dr)}${lvl}: TLS without checking the server’s certificate`, objects: [r], text: `tls.mode ${tt.mode} without caCertificates or credentialName: the proxy encrypts, but does not verify who answers. Name the CA, or set insecureSkipVerify on purpose.` });
      }
    }
  }

  // ---------------------------------------------------------- gateways
  for (const g of arr(snap.gateways)) {
    const sel = obj(obj(g.spec).selector);
    if (!Object.keys(sel).length) continue;
    const hits = pods.filter((p) => matches(sel, labelsOf(p)) && (!cp.revisions.length || true));
    if (!hits.length) {
      add({ code: 'IST0101', severity: 'error', title: `Gateway ${nameOf(g)}: no gateway pod has ${Object.entries(sel).map(([k, v]) => `${k}=${v}`).join(', ')}`, objects: [refOf('Gateway', g)],
        text: 'An Istio Gateway configures the gateway pods its selector picks. None is running, so its servers and the VirtualServices bound to it serve nothing. Install an ingress gateway, or use the Gateway API, where Istio makes the deployment itself.' });
    }
  }
  for (const hr of [...arr(snap.httproutes), ...arr(snap.grpcroutes)]) {
    const kind = hr.kind || 'HTTPRoute';
    for (const p of arr(obj(hr.status).parents)) {
      const acc = arr(p.conditions).find((c) => c.type === 'Accepted');
      const res = arr(p.conditions).find((c) => c.type === 'ResolvedRefs');
      if (acc && acc.status === 'False') add({ code: 'MESH010', severity: 'error', title: `${nameOf(hr)} is not accepted by ${obj(p.parentRef).name}`, objects: [refOf(kind, hr)], text: `${acc.reason}: ${acc.message || ''}` });
      else if (res && res.status === 'False') add({ code: 'IST0101', severity: 'error', title: `${nameOf(hr)}: a backend is not there`, objects: [refOf(kind, hr)], text: `${res.reason}: ${res.message || ''}` });
    }
  }

  // ---------------------------------------------------------- selectors
  const selected = (o) => {
    const sel = istioSelector(o.spec);
    if (!sel || !Object.keys(obj(sel.matchLabels)).length) return null;
    return pods.filter((p) => nsOf(p) === nsOf(o) && matches(sel, labelsOf(p)));
  };
  for (const [kind, list] of [['AuthorizationPolicy', snap.authorizationpolicies], ['PeerAuthentication', snap.peerauthentications], ['RequestAuthentication', snap.requestauthentications], ['Sidecar', snap.sidecars], ['Telemetry', snap.telemetries]]) {
    for (const o of arr(list)) {
      const hit = selected(o);
      if (hit && !hit.length) {
        add({ code: 'IST0127', severity: 'warning', title: `${kind} ${nameOf(o)} selects no workload`, objects: [refOf(kind, o)],
          text: `No pod in ${nsOf(o)} has ${Object.entries(obj(istioSelector(o.spec).matchLabels)).map(([k, v]) => `${k}=${v}`).join(', ')}: it does nothing now. Check its labels against the pods’.` });
      }
    }
  }
  for (const [code, kind, list] of [['IST0111', 'Sidecar', snap.sidecars], ['IST0160', 'Telemetry', snap.telemetries]]) {
    const by = new Map();
    for (const o of arr(list)) if (!istioSelector(o.spec)) { if (!by.has(nsOf(o))) by.set(nsOf(o), []); by.get(nsOf(o)).push(o); }
    for (const [ns, l] of by) if (l.length > 1) add({ code, severity: 'error', title: `${l.length} ${kind}s without a selector in ${ns}`, objects: l.map((o) => refOf(kind, o)), namespace: ns, text: `Only one ${kind} without a selector may be in a namespace; with more, which one counts is not defined.` });
  }

  // ---------------------------------------------------------- authorization
  const saKeys = new Set(arr(snap.serviceaccounts).map((s) => `${nsOf(s)}/${nameOf(s)}`));
  const tds = new Set([cp.trustDomain, ...cp.trustDomainAliases, 'cluster.local', '*']);
  for (const ap of arr(snap.authorizationpolicies)) {
    const r = refOf('AuthorizationPolicy', ap);
    const spec = obj(ap.spec);
    const missingNs = new Set();
    const missingSa = new Set();
    for (const rule of arr(spec.rules)) {
      for (const f of arr(rule.from)) {
        const src = obj(f.source);
        for (const n of [...arr(src.namespaces), ...arr(src.notNamespaces)]) if (!n.includes('*') && !nsNames.has(n)) missingNs.add(n);
        for (const p of [...arr(src.principals), ...arr(src.notPrincipals)]) {
          const m = /^([^/]+)\/ns\/([^/*]+)\/sa\/([^/*]+)$/.exec(p);
          const mn = /^([^/]+)\/ns\/([^/*]+)\//.exec(p);
          if (m && tds.has(m[1]) && !saKeys.has(`${m[2]}/${m[3]}`)) missingSa.add(`${m[2]}/${m[3]}`);
          else if (mn && !nsNames.has(mn[2])) missingNs.add(mn[2]);
        }
      }
    }
    if (missingNs.size) add({ code: 'MESH003', severity: 'warning', title: `${nameOf(ap)} names namespaces that are not there`, objects: [r], text: `${[...missingNs].join(', ')}: no such namespace. The rule matches no client from there; a typo here quietly denies (ALLOW) or lets through (DENY).` });
    if (missingSa.size) add({ code: 'MESH002', severity: 'warning', title: `${nameOf(ap)} names service accounts that are not there`, objects: [r], text: `${[...missingSa].join(', ')}: no such service account. No workload has this identity, so the rule matches nobody. Identities are <trust domain>/ns/<namespace>/sa/<service account>.` });
    if ((spec.action || 'ALLOW') === 'ALLOW' && !arr(spec.rules).length && !spec.provider) {
      add({ code: 'MESH004', severity: 'info', title: `${nameOf(ap)} allows nothing`, objects: [r], text: 'An ALLOW policy without rules matches no request, and once a workload has an ALLOW policy, what none allows is denied: the workloads it selects take no request. That is the “deny all” pattern; make sure it is meant.' });
    }
    if ((ap.metadata.annotations || {})['istio.io/dry-run'] === 'true') {
      add({ code: 'MESH013', severity: 'info', title: `${nameOf(ap)} runs as a dry run`, objects: [r], text: 'Its decisions are logged and counted (envoy_http_rbac with authz_dry_run_result), not enforced. Enforce it when the counts show it is right.', fix: { label: 'Enforce it', action: 'ap-enforce', target: r } });
    }
    const ns = nsOf(ap);
    const m = nsm.get(ns);
    if (ns !== cp.rootNamespace && m && !inMesh(m) && !pods.some((p) => nsOf(p) === ns && podProxy(p).kind === 'sidecar')) {
      add({ code: 'MESH005', severity: 'warning', title: `${nameOf(ap)} has no proxy to enforce it`, objects: [r], text: `No pod in ${ns} has a proxy, so nothing enforces this policy: its workloads take every request. Add ${ns} to the mesh first.`, fix: { label: 'Add the namespace to the mesh', flow: 'join-mesh' } });
    }
  }
  for (const ra of arr(snap.requestauthentications)) {
    const ps = pods.filter((p) => policyApplies(ra, p, cp.rootNamespace));
    const required = arr(snap.authorizationpolicies).some((a) => ps.some((p) => policyApplies(a, p, cp.rootNamespace)) && JSON.stringify(a.spec || {}).includes('requestPrincipals'));
    if (ps.length && !required) {
      add({ code: 'MESH008', severity: 'warning', title: `${nameOf(ra)} checks JWTs, but nothing requires one`, objects: [refOf('RequestAuthentication', ra)],
        text: 'A RequestAuthentication rejects a request with an invalid token, but lets one without a token through. To require a token, add an AuthorizationPolicy that allows only requestPrincipals ["*"] (or denies notRequestPrincipals ["*"]).' });
    }
  }

  // ---------------------------------------------------------- STRICT and clients without a proxy
  const plainCallers = new Map(); // destination workload key → callers seen in plain text (live)
  if (traffic) for (const e of arr(traffic.edges)) if (e.plain && e.rps > 0) { const k = `${e.dstNs}/${e.dstWorkload}`; if (!plainCallers.has(k)) plainCallers.set(k, new Set()); plainCallers.get(k).add(`${e.srcNs}/${e.srcWorkload}`); }
  const noProxy = ws.filter((w) => !w.proxied && !w.ambient && w.pods.length);
  for (const w of ws.filter((x) => x.proxied)) {
    const pod = w.pods.find((p) => p.proxy.kind === 'sidecar').pod;
    const t = tls.forPod(pod);
    if (t.mode !== 'STRICT') continue;
    const allowNs = new Set([w.namespace]);
    for (const ap of arr(snap.authorizationpolicies)) {
      if (!policyApplies(ap, pod, cp.rootNamespace) || (obj(ap.spec).action || 'ALLOW') !== 'ALLOW') continue;
      for (const rule of arr(obj(ap.spec).rules)) for (const f of arr(rule.from)) {
        for (const n of arr(obj(f.source).namespaces)) allowNs.add(n);
        for (const p of arr(obj(f.source).principals)) { const mn = /\/ns\/([^/*]+)\//.exec(p); if (mn) allowNs.add(mn[1]); }
      }
    }
    const callers = noProxy.filter((c) => allowNs.has(c.namespace) && !(c.namespace === w.namespace && c.name === w.name));
    const live = plainCallers.get(`${w.namespace}/${w.name}`);
    if (!callers.length && !live) continue;
    const names = [...new Set([...(live ? [...live] : []), ...callers.map((c) => `${c.namespace}/${c.name}`)])];
    add({ code: 'MESH006', severity: live ? 'error' : 'warning', title: `${w.name} takes only mTLS, but ${names.length === 1 ? 'a client of it has' : `${names.length} of its clients have`} no proxy`,
      objects: [wref(w), ...(t.source ? [refOf('PeerAuthentication', t.source)] : [])], namespace: w.namespace,
      text: `${live ? 'Seen calling it in plain text: ' : 'These workloads have no sidecar and are in a namespace its policies let in: '}${names.slice(0, 6).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}. Under STRICT their connections are reset. Give them a proxy (add their namespace to the mesh), or allow plain text for a while with PERMISSIVE.`,
      fix: t.source ? { label: 'Switch to PERMISSIVE', action: 'pa-permissive', target: refOf('PeerAuthentication', t.source) } : { label: 'Add the clients’ namespace to the mesh', flow: 'join-mesh' } });
  }

  // ---------------------------------------------------------- config outside the mesh
  for (const n of nsObjs) {
    const ns = nameOf(n);
    const m = nsm.get(ns);
    if (inMesh(m) || ns === cp.rootNamespace) continue;
    const cfg = ['virtualservices', 'destinationrules', 'peerauthentications'].reduce((a, k) => a + arr(snap[k]).filter((o) => nsOf(o) === ns).length, 0);
    if (cfg && !pods.some((p) => nsOf(p) === ns && podProxy(p).kind === 'sidecar') && pods.some((p) => nsOf(p) === ns)) {
      add({ code: 'IST0102', severity: 'info', title: `${ns} has Istio configuration, but is not in the mesh`, objects: [refOf('Namespace', n)], namespace: ns,
        text: `${cfg} VirtualService, DestinationRule or PeerAuthentication object${cfg > 1 ? 's are' : ' is'} here, and its pods have no proxy. The rules apply to clients elsewhere in the mesh only. Add it to the mesh to have them apply to its own pods.`,
        fix: { label: 'Add it to the mesh', flow: 'join-mesh' } });
    }
  }

  return out.sort((a, b) => SEV[a.severity] - SEV[b.severity] || a.namespace.localeCompare(b.namespace) || a.code.localeCompare(b.code) || a.title.localeCompare(b.title));
}

const pctOf = (f) => { const p = f.percentage ?? f.percent; return p == null ? '100%' : `${typeof p === 'object' ? p.value : p}%`; };

// counts: findings by severity.
export const counts = (fs) => ({ error: fs.filter((f) => f.severity === 'error').length, warning: fs.filter((f) => f.severity === 'warning').length, info: fs.filter((f) => f.severity === 'info').length });

// about: the findings about an object.
export const about = (fs, r) => fs.filter((f) => f.objects.some((o) => o.kind === r.kind && o.name === r.name && (o.namespace || '') === (r.namespace || '')));

// inNamespace: the findings of a namespace ('' for all).
export const inNamespace = (fs, ns) => (ns ? fs.filter((f) => f.namespace === ns || f.objects.some((o) => o.namespace === ns || (o.kind === 'Namespace' && o.name === ns))) : fs);
