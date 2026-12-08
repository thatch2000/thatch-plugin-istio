// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// The forms of the plugin's actions (their ask steps' schemaFrom). Each
// gets the action's context ({ object, answers, ns, now }) and the
// frame's api, reads what it needs, and gives a JSON Schema: the fields
// the person answers, and hidden fields with what the plugin worked out
// (as JSON text) that the manifest's change steps put into objects with
// `fromJson`. Each says in its description what will happen, and what it
// may break, before the dry run and the diff.

import { arr, labelsOf, nameOf, nsOf, obj, PROTOCOLS, protocolOf, shortHost } from './k8s.js';
import { controlPlane, inMesh, mtls as mtlsOf, namespaceMode, podProxy, wantsProxy, workloads as workloadsOf } from './mesh.js';
import { drFor, meshVs, podsOf, services as servicesOf, subsetPods } from './services.js';
import { load } from './load.js';
import { bySubset, sample } from './stats.js';
import { validate } from './validate.js';
import { pctWords, rateWords } from './graph.js';

// ------------------------------------------------------------ helpers --

const fresh = (api) => load(api);
const hidden = (v) => ({ type: 'string', 'x-hidden': true, default: typeof v === 'string' ? v : JSON.stringify(v) });
const form = (description, properties = {}, required = []) => ({ type: 'object', description, properties: Object.keys(properties).length ? properties : { noop: hidden('') }, required });
const list = (xs, max = 6) => (xs.length > max ? `${xs.slice(0, max).join(', ')} and ${xs.length - max} more` : xs.join(', '));
const yesField = (title, why) => ({ type: 'string', title, description: why, enum: ['Not yet', 'Yes, go on'], default: 'Not yet', pattern: '^Yes', 'x-patternWords': 'say “Yes, go on” to go on, or go back' });
const objNs = (ctx) => (ctx.object && ctx.object.kind === 'Namespace' ? nameOf(ctx.object) : nsOf(ctx.object) || ctx.answers.namespace || ctx.ns || '');
const MESH_LABELS = ['istio-injection', 'istio.io/rev', 'istio.io/dataplane-mode'];
const ANN = 'istio.maltej.github.io';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function nsObject(snap, name) {
  return arr(snap.namespaces).find((n) => nameOf(n) === name) || { metadata: { name, labels: {} } };
}

function serviceOf(snap, o) {
  return servicesOf(snap).find((s) => s.name === nameOf(o) && s.namespace === nsOf(o));
}

// liveFor samples the proxies of pods for a few seconds; quiet on a
// refusal (the window may not pass pod proxy paths to plugins).
async function liveFor(api, pods, seconds = 3) {
  const ps = pods.filter((p) => podProxy(p).kind === 'sidecar' && obj(p.status).phase === 'Running').slice(0, 12);
  if (!ps.length) return { edges: [], note: 'no proxy to read' };
  try {
    const r = await sample(api, ps, { seconds, limit: 12 });
    if (r.refused) return { edges: [], note: `live traffic could not be read (${r.refused})` };
    return { edges: r.edges, note: '' };
  } catch (e) {
    return { edges: [], note: `live traffic could not be read (${e.message})` };
  }
}

// ------------------------------------------------------------ restarts --

const SLOTS = { Deployment: ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'], StatefulSet: ['s0', 's1', 's2'], DaemonSet: ['a0', 'a1'] };

// restartPlan: one workload's restart, said before it is made.
async function restartPlan(ctx, api) {
  const snap = await fresh(api);
  const cp = controlPlane(snap);
  const o = ctx.object;
  const nsm = namespaceMode(nsObject(snap, nsOf(o)), cp);
  const w = workloadsOf(snap, cp).find((x) => x.kind === o.kind && x.namespace === nsOf(o) && x.name === nameOf(o));
  const tplLabels = obj(obj(obj(obj(o.spec).template).metadata).labels);
  const optOut = tplLabels['sidecar.istio.io/inject'] === 'false';
  const lines = [];
  if (w) {
    lines.push(`${w.pods.length} pod${w.pods.length === 1 ? '' : 's'}: ${w.proxied} with a proxy (${w.versions.join(', ') || 'none'}), ${w.missing.length} without one that should have it, ${w.outdated.length} with an older proxy than istiod ${cp.version || ''}.`);
  }
  const strat = obj(obj(o.spec).strategy);
  if (o.kind === 'Deployment') lines.push(`It rolls: ${strat.type === 'Recreate' ? 'all pods stop first (Recreate)' : `new pods first, at most ${obj(strat.rollingUpdate).maxUnavailable ?? '25%'} unavailable at a time`}.`);
  const props = { workload: hidden(nameOf(o)) };
  const req = [];
  if (!inMesh(nsm) && tplLabels['sidecar.istio.io/inject'] !== 'true') {
    lines.push(`Its namespace ${nsOf(o)} is not in the mesh: its new pods start without a proxy, too. Add the namespace to the mesh first (Istio › Add a namespace to the mesh).`);
    props.anyway = yesField('Restart anyway?', 'It does not give it a proxy.');
    req.push('anyway');
  } else if (optOut) {
    lines.push('Its pods opt out of the mesh (sidecar.istio.io/inject: "false" in its template): they start without a proxy again.');
  } else {
    lines.push(`Its new pods get the proxy of ${nsm.revision ? `revision ${nsm.revision}` : 'the default revision'}${nsm.mode === 'ambient' ? ' (ambient: ztunnel, no sidecar)' : ''}.`);
  }
  return form(lines.join(' '), props, req);
}

// restartForm: the workloads of a namespace whose pods lack the proxy
// they should have, or have an old one: each with a box, on by default.
async function restartForm(ctx, api) {
  const snap = await fresh(api);
  const cp = controlPlane(snap);
  const ns = objNs(ctx);
  const ws = workloadsOf(snap, cp).filter((w) => w.namespace === ns && SLOTS[w.kind]);
  const nsm = namespaceMode(nsObject(snap, ns), cp);
  const need = ws.filter((w) => w.missing.length || w.outdated.length || (w.mode !== nsm.mode));
  const props = {};
  const used = { Deployment: 0, StatefulSet: 0, DaemonSet: 0 };
  const left = [];
  for (const w of need) {
    const slot = SLOTS[w.kind][used[w.kind]];
    if (!slot) { left.push(w.name); continue; }
    used[w.kind] += 1;
    props[slot] = hidden(w.name);
    const why = w.missing.length ? `${w.missing.length} of ${w.pods.length} pods without a proxy` : w.outdated.length ? `${w.outdated.length} pods with an older proxy (${w.versions.join(', ')})` : 'its pods are not as the namespace says';
    props[`use_${slot}`] = { type: 'boolean', title: `${w.kind} ${w.name}`, description: `Restart ${w.kind.toLowerCase()} ${w.name}: ${why}`, default: true, 'x-section': 'Restart' };
  }
  const ok = ws.filter((w) => !need.includes(w)).map((w) => w.name);
  const desc = need.length
    ? `A rolling restart each: new pods start with the proxy of ${nsm.revision || 'the default revision'}, then the old ones stop.${ok.length ? ` Already right: ${list(ok)}.` : ''}${left.length ? ` Too many for one go; restart these after: ${list(left)}.` : ''}`
    : `Every workload in ${ns} has the proxy it should have${ok.length ? ` (${list(ok)})` : ''}: nothing to restart.`;
  props.restarting = hidden(need.length ? 'yes' : '');
  return form(desc, props);
}

// rolloutCheck waits a little for the restarted workloads' pods and says
// how far they are: pods with the proxy, pods still old.
async function rolloutCheck(ctx, api) {
  const o = ctx.object || {};
  const ns = objNs(ctx);
  const names = o.kind && o.kind !== 'Namespace' ? [nameOf(o)] : Object.values(SLOTS).flat().filter((s) => ctx.answers[s] && ctx.answers[`use_${s}`] !== false).map((s) => ctx.answers[s]);
  const t0 = Date.now();
  let last = null;
  for (;;) {
    const snap = await fresh(api);
    const cp = controlPlane(snap);
    const ws = workloadsOf(snap, cp).filter((w) => w.namespace === ns && (!names.length || names.includes(w.name)));
    const terminating = arr(snap.pods).filter((p) => nsOf(p) === ns && p.metadata.deletionTimestamp).length;
    const pods = ws.reduce((a, w) => a + w.pods.length, 0);
    const good = ws.reduce((a, w) => a + w.pods.filter((p) => (p.proxy.kind !== 'none' || !p.wants) && !(p.proxy.kind === 'sidecar' && cp.revisionOf(p.proxy.revision) && p.proxy.version !== cp.revisionOf(p.proxy.revision).version) && p.proxy.ready !== false).length, 0);
    last = { ws, pods, good, terminating, cp };
    if ((pods && good === pods && !terminating) || Date.now() - t0 > 11000) break;
    await wait(2500);
  }
  const { ws, pods, good, terminating } = last;
  const done = pods && good === pods && !terminating;
  const per = ws.map((w) => `${w.name}: ${w.proxied}/${w.pods.length} with a proxy${w.versions.length ? ` (${w.versions.join(', ')})` : ''}`);
  const desc = done
    ? `Done: ${pods === 1 ? "its pod runs" : `all ${pods} pods run`} with ${pods === 1 ? "its" : "their"} proxy. ${per.join(' · ')}.`
    : `Still rolling: ${good} of ${pods} pods are right${terminating ? `, ${terminating} old ones stopping` : ''}. ${per.join(' · ')}. It goes on by itself; the Proxies page shows it.`;
  return form(desc, { rolled: hidden(done ? 'yes' : '') });
}

// ------------------------------------------------------------ join --

// joinForm: how the namespace joins the mesh, of the ways this mesh has.
async function joinForm(ctx, api) {
  const snap = await fresh(api);
  const cp = controlPlane(snap);
  const ns = objNs(ctx);
  const m = namespaceMode(nsObject(snap, ns), cp);
  const ways = [];
  const words = [];
  const labels = {};
  const def = cp.revisions.find((r) => r.name === cp.defaultRevision) || cp.revisions[0];
  if (def) {
    ways.push('istio-injection=enabled');
    labels['istio-injection=enabled'] = `Sidecar · default revision (${def.version})`;
    words.push(`istio-injection=enabled: a sidecar of the default revision, now ${def.name} (${def.version})`);
  }
  for (const r of cp.revisions) {
    if (r !== def || r.name !== 'default') {
      ways.push(`istio.io/rev=${r.name}`);
      labels[`istio.io/rev=${r.name}`] = `Sidecar · revision ${r.name} (${r.version})`;
      words.push(`istio.io/rev=${r.name}: a sidecar of revision ${r.name}, pinned`);
    }
    for (const t of r.tags) {
      if (t === 'default') continue;
      ways.push(`istio.io/rev=${t}`);
      labels[`istio.io/rev=${t}`] = `Sidecar · tag ${t} (now ${r.name})`;
      words.push(`istio.io/rev=${t}: a sidecar of whatever the tag ${t} points at`);
    }
  }
  if (cp.ztunnel) { ways.push('istio.io/dataplane-mode=ambient'); labels['istio.io/dataplane-mode=ambient'] = 'Ambient · ztunnel, no sidecar'; words.push('istio.io/dataplane-mode=ambient: no sidecar; ztunnel on each node does mTLS'); }
  const now = m.label && ways.includes(m.label) ? m.label : ways[0];
  const desc = `${ns} is ${inMesh(m) ? `in the mesh now (${m.label})` : 'not in the mesh'}. ${words.join(' · ')}.`;
  return form(desc, { how: { type: 'string', title: 'How', enum: ways.length ? ways : ['istio-injection=enabled'], enumLabels: labels, default: now, description: 'Its label is set in the next step; the other mesh labels are removed.' } }, ['how']);
}

// joinPlan: the labels, and what needs a restart afterwards.
async function joinPlan(ctx, api) {
  const snap = await fresh(api);
  const cp = controlPlane(snap);
  const ns = objNs(ctx);
  const n = nsObject(snap, ns);
  const [k, v] = String(ctx.answers.how || 'istio-injection=enabled').split('=');
  const labels = {};
  for (const l of MESH_LABELS) if (l !== k && labelsOf(n)[l] !== undefined) labels[l] = null;
  labels[k] = v;
  const removed = Object.keys(labels).filter((l) => labels[l] === null);
  const ws = workloadsOf(snap, cp).filter((w) => w.namespace === ns && SLOTS[w.kind]);
  const sidecar = k !== 'istio.io/dataplane-mode';
  const nsAfter = { ...n, metadata: { ...n.metadata, labels: { ...labelsOf(n), [k]: v } } };
  const after = namespaceMode(nsAfter, cp);
  const restart = sidecar ? ws.filter((w) => w.pods.some((p) => p.proxy.kind !== 'sidecar' && wantsProxy(p.pod, after))) : ws.filter((w) => w.proxied);
  const desc = `Sets ${k}=${v}${removed.length ? `, removes ${removed.join(', ')}` : ''}. ` + (sidecar
    ? `Running pods keep running as they are: a pod gets its sidecar when it starts. ${restart.length ? `${list(restart.map((w) => w.name))} need${restart.length === 1 ? 's' : ''} a restart for it (the next step).` : 'No running pod needs a restart.'}`
    : `ztunnel takes its pods' traffic at once, without a restart${restart.length ? `; ${list(restart.map((w) => w.name))} still have sidecars until they restart` : ''}.`);
  return form(desc, { labels: hidden(labels), needsRestart: hidden(restart.length ? 'yes' : '') });
}

// revisionForm: the revisions or tags a namespace can move to.
async function revisionForm(ctx, api) {
  const snap = await fresh(api);
  const cp = controlPlane(snap);
  const ns = objNs(ctx);
  const m = namespaceMode(nsObject(snap, ns), cp);
  const to = [];
  for (const r of cp.revisions) {
    if (r.name !== m.revision) to.push(r.name);
    for (const t of r.tags) if (t !== m.revision && t !== 'default') to.push(t);
  }
  if (!to.length) {
    return form(`Only one control plane revision runs (${cp.revisions.map((r) => `${r.name}, ${r.version}`).join('; ') || 'none'}), and ${ns} uses it. A canary upgrade installs a second istiod with a revision of its own (istioctl install --set revision=…); then this moves namespaces to it one at a time, and back if it goes wrong.`, {
      to: { type: 'string', title: 'To', enum: [m.revision || 'default'], default: m.revision || 'default', 'x-mono': true },
      nothing: yesField('Nothing to switch to', 'Go back: there is no other revision.'),
    }, ['nothing']);
  }
  return form(`${ns} uses ${m.revision || 'no revision'} now${m.tag ? ` (through the tag ${m.tag})` : ''}. Its pods keep their proxies until they restart (the next step).`, {
    to: { type: 'string', title: 'To revision or tag', enum: to, default: to[0], 'x-mono': true, description: 'A tag moves with the revision it points at; a revision pins.' },
  }, ['to']);
}

async function revisionPlan(ctx, api) {
  const snap = await fresh(api);
  const ns = objNs(ctx);
  const n = nsObject(snap, ns);
  const labels = { 'istio.io/rev': ctx.answers.to };
  for (const l of ['istio-injection', 'istio.io/dataplane-mode']) if (labelsOf(n)[l] !== undefined) labels[l] = null;
  return form(`Sets istio.io/rev=${ctx.answers.to}${Object.keys(labels).length > 1 ? `, removes ${Object.keys(labels).slice(1).join(', ')}` : ''}.`, { labels: hidden(labels), needsRestart: hidden('yes') });
}

// ------------------------------------------------------------ mTLS --

// mtlsCheck: what STRICT would refuse. Clients without a proxy that call
// the namespace (from its policies and from live traffic in plain text),
// and its own pods without a proxy, which STRICT does not cover.
async function mtlsCheck(ctx, api) {
  const snap = await fresh(api);
  const cp = controlPlane(snap);
  const o = ctx.object || {};
  const isPa = o.kind === 'PeerAuthentication';
  const ns = isPa ? nsOf(o) : objNs(ctx);
  const mode = isPa ? 'STRICT' : ctx.answers.mode || 'STRICT';
  const meshWide = ns === cp.rootNamespace && (!isPa || !obj(o.spec).selector);
  // What the policy changes: the namespaces whose mode comes from it.
  const existing = isPa ? o : arr(snap.peerauthentications).find((p) => nsOf(p) === ns && !istioSel(p));
  const tls = mtlsOf(snap);
  const reaches = (n) => (meshWide ? tls.nsMode(n).from !== 'namespace' || n === ns : n === ns);
  const pods = arr(snap.pods).filter((p) => reaches(nsOf(p)));
  const live = mode === 'STRICT' ? await liveFor(api, pods, 3) : { edges: [], note: '' };
  // the findings with the policy, less those there are already
  const planned = { apiVersion: 'security.istio.io/v1', kind: 'PeerAuthentication', metadata: { name: existing ? nameOf(existing) : 'default', namespace: ns }, spec: { ...obj(existing && existing.spec), mtls: { mode } } };
  const after = { ...snap, peerauthentications: [...arr(snap.peerauthentications).filter((p) => p !== existing), planned] };
  const mesh6 = (s) => validate(s, { traffic: live.edges }).filter((f) => f.code === 'MESH006' && reaches(f.namespace));
  const already = new Set(mesh6(snap).map((f) => f.title));
  const fs = mesh6(after).filter((f) => !already.has(f.title));
  const plainCallers = [...live.edges.filter((e) => e.plain && reaches(e.dstNs) && tls.nsMode(e.dstNs).mode !== 'STRICT').reduce((m, e) => {
    const who = !e.srcWorkload || e.srcWorkload === 'unknown' ? 'clients without a proxy' : `${e.srcWorkload}.${e.srcNs}`;
    const k = `${who} → ${e.dstWorkload}`;
    m.set(k, (m.get(k) || 0) + e.rps);
    return m;
  }, new Map())].map(([k, rps]) => `${k} (${rateWords(rps)})`);
  const bare = pods.filter((p) => podProxy(p).kind === 'none').map(nameOf);
  const words = [];
  words.push(meshWide ? `Mesh-wide: a PeerAuthentication in ${ns} (the root namespace) without a selector sets every namespace that has none of its own.` : `The namespace's own PeerAuthentication ${existing ? `${nameOf(existing)} (now ${obj(obj(existing.spec).mtls).mode || 'UNSET'})` : '“default”, made new'}; a workload's own policy still wins over it.`);
  if (mode === 'STRICT') {
    words.push('With STRICT its proxies take only mTLS: a client without a proxy is refused (connection reset).');
    if (fs.length) words.push(`Their clients without a proxy are refused then: ${list(fs.map((f) => f.title.replace(/ takes only mTLS.*/, '')))}.`);
    if (already.size) words.push(`Refused already, by a policy of their own: ${list([...already].map((t) => t.replace(/ takes only mTLS.*/, '')))}.`);
    if (plainCallers.length) words.push(`Plain text seen live just now: ${list(plainCallers)}.`);
    const proxied = pods.filter((p) => podProxy(p).kind !== 'none');
    if (meshWide) {
      const own = [...new Set(arr(snap.peerauthentications).filter((p) => !istioSel(p) && nsOf(p) !== ns).map(nsOf))];
      if (own.length) words.push(`Not for ${list(own)}: ${own.length === 1 ? 'it has a policy' : 'they have policies'} of ${own.length === 1 ? 'its' : 'their'} own.`);
    }
    if (!proxied.length) words.push(`It reaches no pod with a proxy now: nothing is refused yet, but it holds for each namespace that joins the mesh without a policy of its own.`);
    else if (!fs.length && !plainCallers.length) words.push(`No client without a proxy was found${live.note ? ` (${live.note})` : ' in live traffic or in its policies'}.`);
    if (bare.length && meshWide) words.push(`${bare.length} pods without a proxy in the namespaces it reaches take plain text anyway.`);
    else if (bare.length) words.push(`Not covered: ${list(bare)} ${bare.length === 1 ? 'has' : 'have'} no proxy, so ${bare.length === 1 ? 'it takes' : 'they take'} plain text anyway.`);
  } else words.push(`${mode}: its proxies take ${mode === 'PERMISSIVE' ? 'mTLS and plain text: nothing is refused, but plain text is not authenticated' : 'plain text only: no identity, AuthorizationPolicies on principals deny everything'}.`);
  const props = {
    paName: hidden(existing ? nameOf(existing) : 'default'),
    create: hidden(existing ? '' : 'yes'),
    patch: hidden(existing ? 'yes' : ''),
  };
  const req = [];
  if (mode === 'STRICT' && (fs.length || plainCallers.length)) { props.accept = yesField('Refuse them?', 'Or go back, and put those clients into the mesh first.'); req.push('accept'); }
  return form(words.join(' '), props, req);
}
const istioSel = (p) => { const s = obj(obj(p.spec).selector); return Object.keys(obj(s.matchLabels)).length > 0; };

// mtlsVerify: after the change, what the namespace's proxies take now.
async function mtlsVerify(ctx, api) {
  const snap = await fresh(api);
  const o = ctx.object || {};
  const ns = o.kind === 'PeerAuthentication' ? nsOf(o) : objNs(ctx);
  const pods = arr(snap.pods).filter((p) => nsOf(p) === ns);
  const live = await liveFor(api, pods, 3);
  const into = live.edges.filter((e) => e.dstNs === ns && e.rps > 0);
  const m = into.filter((e) => e.mtls).reduce((a, e) => a + e.rps, 0);
  const all = into.reduce((a, e) => a + e.rps, 0);
  const strict = mtlsOf(snap).nsMode(ns).mode === 'STRICT';
  return form(all ? `Live over 3 s: ${rateWords(all)} into ${ns}, ${pctWords(m / all)} of it mTLS.${strict ? ' Clients without a proxy are refused now: their connections are reset before they are a request, so they do not count here.' : ''}` : `No request into ${ns} in 3 s${live.note ? ` (${live.note})` : ''}. The Services page shows each service's mTLS now.`, { verified: hidden('yes') });
}

// ------------------------------------------------------------ canary --

const versionLabel = (pods) => (pods.some((p) => labelsOf(p).version) ? 'version' : pods.some((p) => labelsOf(p)['app.kubernetes.io/version']) ? 'app.kubernetes.io/version' : 'version');

async function canaryForm(ctx, api) {
  const snap = await fresh(api);
  const s = serviceOf(snap, ctx.object);
  if (!s) return form('The service is not there.', { stop: yesField('Stop', 'Go back.') }, ['stop']);
  const label = versionLabel(s.pods);
  const versions = [...new Set(s.pods.map((p) => labelsOf(p)[label]).filter(Boolean))].sort();
  const props = { label: hidden(label) };
  if (versions.length < 2) {
    return form(`${s.name}'s pods have ${versions.length ? `one ${label}, ${versions[0]}` : `no ${label} label`}. A canary needs a second deployment behind the service whose pods carry ${label}=<new version> (and the service's selector labels). Deploy it with 0 traffic in mind: the route below decides.`, { ...props, stop: yesField('No second version yet', 'Go back and deploy one.') }, ['stop']);
  }
  const count = Object.fromEntries(versions.map((v) => [v, `${v} · ${s.pods.filter((p) => labelsOf(p)[label] === v).length} pods`]));
  props.stable = { type: 'string', title: 'Stable', enum: versions, enumLabels: count, default: versions[0], 'x-mono': true, description: 'Takes all traffic now.' };
  props.canary = { type: 'string', title: 'Canary', enum: versions, enumLabels: count, default: versions[versions.length - 1], 'x-mono': true, description: 'Gets a share step by step.' };
  const by = versions.map((v) => `${v}: ${s.pods.filter((p) => labelsOf(p)[label] === v).length} pods`);
  return form(`${s.name} has ${versions.length} versions by its pods' ${label} label (${by.join(', ')}). ${s.vs.length ? `Its VirtualService ${nameOf(s.vs[0])} is changed` : 'A VirtualService is made'}, and ${s.dr ? `its DestinationRule ${nameOf(s.dr)} gets the subsets it lacks` : 'a DestinationRule with a subset per version'}.`, props, ['stable', 'canary']);
}

async function canaryPlan(ctx, api) {
  const snap = await fresh(api);
  const s = serviceOf(snap, ctx.object);
  const { stable, canary, label = 'version' } = ctx.answers;
  if (!s || !stable || !canary || stable === canary) return form('Stable and canary must be two different versions: go back.', { stop: yesField('Cannot go on', 'Go back.') }, ['stop']);
  const host = s.name;
  const subsets = arr(obj(s.dr && s.dr.spec).subsets).map((x) => ({ ...x }));
  const want = [[stable], [canary]].map(([v]) => ({ name: v.replace(/[^a-z0-9-]/gi, '-').toLowerCase(), labels: { [label]: v } }));
  for (const w of want) if (!subsets.some((x) => x.name === w.name)) subsets.push(w);
  const sub = (v) => (subsets.find((x) => obj(x.labels)[label] === v) || want.find((x) => x.labels[label] === v)).name;
  const dest = (v, weight) => ({ destination: { host, subset: sub(v) }, weight });
  const vs = s.vs.find(meshVs);
  const props = {
    host: hidden(host),
    drName: hidden(s.dr ? nameOf(s.dr) : host),
    drCreate: hidden(s.dr ? '' : 'yes'),
    drPatch: hidden(s.dr ? 'yes' : ''),
    subsets: hidden(subsets),
    vsName: hidden(vs ? nameOf(vs) : host),
    vsCreate: hidden(vs ? '' : 'yes'),
    vsPatch: hidden(vs ? 'yes' : ''),
  };
  let http;
  if (vs) {
    http = arr(obj(vs.spec).http).map((r) => ({ ...r }));
    const i = Math.max(0, http.findIndex((r) => !r.match));
    if (!http.length) http.push({});
    http[i] = { ...http[i], route: [dest(stable, 100), dest(canary, 0)] };
  } else http = [{ route: [dest(stable, 100), dest(canary, 0)] }];
  props.http = hidden(http);
  const lost = arr(obj(s.dr && s.dr.spec).subsets).filter((x) => !subsetPods(x, s.pods).length).map((x) => x.name);
  return form(`Subsets ${subsets.map((x) => x.name).join(', ')} in ${props.drName.default}${lost.length ? ` (${list(lost)} select${lost.length === 1 ? 's' : ''} no pod)` : ''}; the ${vs ? 'catch-all' : 'only'} route of ${props.vsName.default} sends ${stable} 100%, ${canary} 0%. Nothing changes for clients yet: the next steps shift the weights.`, props);
}

// shiftForm: the weights now, the subsets' live error rates, and the next
// weight for the canary.
async function shiftForm(ctx, api) {
  const snap = await fresh(api);
  const vs = ctx.object;
  const { route, i } = canaryRoute(vs);
  if (!route) return form(`${nameOf(vs)} has no route that splits between two subsets: set one up with Shift traffic on its Service.`, { stop: yesField('Cannot go on', 'Go back.') }, ['stop']);
  const host = route.route[0].destination.host;
  const ns = nsOf(vs);
  const svc = arr(snap.services).find((x) => nameOf(x) === shortHost(host).split('.')[0] && nsOf(x) === (shortHost(host).split('.')[1] || ns));
  const pods = svc ? podsOf(svc, snap.pods) : [];
  const live = await liveFor(api, pods, 3);
  const subs = bySubset(live.edges, svc ? nameOf(svc) : '', svc ? nsOf(svc) : ns);
  const dr = drFor(fqdnOf(host, ns), snap.destinationrules, { clientNs: ns, serviceNs: ns, rootNs: controlPlane(snap).rootNamespace });
  const versionOf = (subset) => { const x = arr(obj(dr && dr.spec).subsets).find((y) => y.name === subset); return x ? Object.values(obj(x.labels))[0] : subset; };
  const [a, b] = route.route;
  const now = b.weight ?? 0;
  const words = [`Now: ${a.destination.subset} ${a.weight ?? 0}%, ${b.destination.subset} ${now}%.`];
  for (const d of route.route) {
    const x = subs.find((y) => y.version === versionOf(d.destination.subset));
    if (x) words.push(`${d.destination.subset}: ${rateWords(x.rps)}, ${pctWords(x.rate)} errors.`);
  }
  if (!subs.length) words.push(live.note ? `Live error rates: ${live.note}.` : 'No request in the last 3 s.');
  const ca = subs.find((y) => y.version === versionOf(b.destination.subset));
  const st = subs.find((y) => y.version === versionOf(a.destination.subset));
  if (ca && ca.rps > 0 && ca.rate > (st ? st.rate : 0) + 0.01) words.push(`The canary fails more than stable: consider 0 (roll back).`);
  const steps = ['0', '5', '10', '25', '50', '75', '100'];
  const next = steps.find((x) => Number(x) > now) || '100';
  return form(words.join(' '), {
    weight: { type: 'string', title: `${b.destination.subset}'s share`, enum: steps, enumLabels: Object.fromEntries(steps.map((x) => [x, x === '0' ? `0%: roll back, all to ${a.destination.subset}` : x === '100' ? `100%: all to ${b.destination.subset}` : `${x}% to ${b.destination.subset}, ${100 - Number(x)}% to ${a.destination.subset}`])), default: ctx.answers.weight && ctx.answers.weight !== String(now) ? ctx.answers.weight : next, 'x-mono': true, description: `Percent of requests to ${b.destination.subset}; ${a.destination.subset} gets the rest. 0% rolls all of it back.` },
    routeIndex: hidden(String(i)),
  }, ['weight']);
}

function canaryRoute(vs) {
  const http = arr(obj(vs && vs.spec).http);
  for (let i = 0; i < http.length; i++) {
    const r = http[i];
    if (arr(r.route).length >= 2 && r.route.every((d) => d.destination && d.destination.subset)) return { route: r, i };
  }
  return { route: null, i: -1 };
}
const fqdnOf = (host, ns) => (host.includes('.') ? (host.endsWith('.svc.cluster.local') ? host : `${host}.svc.cluster.local`) : `${host}.${ns}.svc.cluster.local`);

async function shiftPlan(ctx) {
  const vs = ctx.object;
  const { route, i } = canaryRoute(vs);
  const w = Math.max(0, Math.min(100, Number(ctx.answers.weight) || 0));
  const http = arr(obj(vs.spec).http).map((r) => ({ ...r }));
  if (!route) return form('No split route.', { stop: yesField('Cannot go on', 'Go back.') }, ['stop']);
  const [a, b, ...rest] = route.route;
  http[i] = { ...route, route: [{ ...a, weight: 100 - w }, { ...b, weight: w }, ...rest.map((d) => ({ ...d, weight: 0 }))] };
  return form(`${a.destination.subset} ${100 - w}%, ${b.destination.subset} ${w}%. The proxies have it within seconds.`, { http: hidden(http) });
}

// shiftCheck: some seconds after the shift, the subsets' error rates.
async function shiftCheck(ctx, api) {
  const snap = await fresh(api);
  const vs = ctx.result || ctx.object;
  const { route } = canaryRoute(vs);
  if (!route) return form('Done.', { checked: hidden('yes') });
  const host = route.route[0].destination.host;
  const ns = nsOf(vs);
  const name = shortHost(host).split('.')[0];
  const svc = arr(snap.services).find((x) => nameOf(x) === name && nsOf(x) === (shortHost(host).split('.')[1] || ns));
  const live = await liveFor(api, svc ? podsOf(svc, snap.pods) : [], 6);
  const subs = bySubset(live.edges, name, svc ? nsOf(svc) : ns);
  const words = [`Shifted: ${route.route.map((d) => `${d.destination.subset} ${d.weight ?? 0}%`).join(', ')}.`];
  if (subs.length) words.push(`Live over 6 s: ${subs.map((x) => `${x.version} ${rateWords(x.rps)}, ${pctWords(x.rate)} errors`).join('; ')}.`);
  else words.push(live.note ? `Live: ${live.note}.` : 'No request in 6 s.');
  return form(words.join(' '), { checked: hidden('yes') });
}

async function rollbackPlan(ctx) {
  return shiftPlan({ ...ctx, answers: { ...ctx.answers, weight: '0' } });
}

// ------------------------------------------------------------ expose --

async function exposeForm(ctx, api) {
  const snap = await fresh(api);
  const s = serviceOf(snap, ctx.object);
  const gws = [];
  const gwWords = {};
  for (const g of arr(snap.k8sgateways)) { const v = `gateway-api:${nsOf(g)}/${nameOf(g)}`; gws.push(v); gwWords[v] = `${nsOf(g)}/${nameOf(g)} · Gateway API, class ${obj(g.spec).gatewayClassName}`; }
  for (const g of arr(snap.gateways)) { const v = `istio:${nsOf(g)}/${nameOf(g)}`; gws.push(v); gwWords[v] = `${nsOf(g)}/${nameOf(g)} · Istio Gateway`; }
  if (!gws.length) return form('No gateway in the cluster: install one (an Istio ingress gateway, or a Gateway of the Gateway API) first.', { stop: yesField('No gateway', 'Go back.') }, ['stop']);
  const g0 = arr(snap.k8sgateways)[0];
  const wild = g0 ? arr(obj(g0.spec).listeners).map((l) => l.hostname).find((x) => x && x.startsWith('*.')) : '';
  const ports = s ? s.ports.map((p) => String(p.port)) : ['80'];
  return form(`Routes requests from a gateway to ${s ? s.name : 'the service'}. Gateway API gateways get an HTTPRoute in ${nsOf(ctx.object)}; an Istio Gateway gets a VirtualService bound to it.`, {
    gateway: { type: 'string', title: 'Gateway', enum: gws, enumLabels: gwWords, default: gws[0] },
    hostname: { type: 'string', title: 'Hostname', default: wild ? `${nameOf(ctx.object)}${wild.slice(1)}` : `${nameOf(ctx.object)}.example.com`, pattern: '^(\\*\\.)?[a-z0-9]([-a-z0-9]*[a-z0-9])?(\\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)+$', 'x-patternWords': 'a DNS name', 'x-mono': true },
    path: { type: 'string', title: 'Path prefix', default: '/', pattern: '^/', 'x-mono': true },
    port: { type: 'string', title: 'Service port', enum: ports, default: ports[0], 'x-mono': true },
  }, ['gateway', 'hostname', 'path', 'port']);
}

async function exposePlan(ctx, api) {
  const snap = await fresh(api);
  const svc = ctx.object;
  const ns = nsOf(svc);
  const [kindWords, gref = ''] = String(ctx.answers.gateway || '').split(':');
  const [gns, gname] = gref.split('/');
  const host = ctx.answers.hostname;
  const name = `${nameOf(svc)}-${gname}`.slice(0, 63);
  const props = { routeName: hidden(name), gatewayName: hidden(gref) };
  const words = [];
  const req = [];
  if (kindWords === 'gateway-api') {
    const g = arr(snap.k8sgateways).find((x) => nsOf(x) === gns && nameOf(x) === gname);
    const nsLabels = labelsOf(nsObject(snap, ns));
    const fits = arr(obj(g && g.spec).listeners).filter((l) => ['HTTP', 'HTTPS'].includes(l.protocol)).map((l) => {
      const from = obj(obj(obj(l.allowedRoutes).namespaces)).from || 'Same';
      const okNs = from === 'All' || (from === 'Same' && gns === ns) || (from === 'Selector' && Object.entries(obj(obj(obj(obj(l.allowedRoutes).namespaces).selector).matchLabels)).every(([k, v]) => nsLabels[k] === v));
      const okHost = !l.hostname || l.hostname === host || (l.hostname.startsWith('*.') && host.endsWith(l.hostname.slice(1)) && !host.slice(0, -l.hostname.length + 1).includes('.'));
      return { l, okNs, okHost, from };
    });
    const good = fits.filter((f) => f.okNs && f.okHost);
    if (good.length) words.push(`Listener${good.length > 1 ? 's' : ''} ${good.map((f) => `${f.l.name} (${f.l.protocol} ${f.l.port}${f.l.hostname ? `, ${f.l.hostname}` : ''})`).join(', ')} take${good.length === 1 ? 's' : ''} it.`);
    else {
      words.push(`No listener of ${gref} takes an HTTPRoute for ${host} from ${ns}: ${fits.map((f) => `${f.l.name}: ${!f.okNs ? `routes only from ${f.from === 'Same' ? gns : 'selected namespaces'}` : `hostname ${f.l.hostname}`}`).join('; ') || 'it has no HTTP listener'}. The route would not be accepted.`);
      props.anyway = yesField('Make it anyway?', 'The gateway would not accept it.');
      req.push('anyway');
    }
    props.httproute = hidden({
      parentRefs: [{ group: 'gateway.networking.k8s.io', kind: 'Gateway', name: gname, namespace: gns }],
      hostnames: [host],
      rules: [{ matches: [{ path: { type: 'PathPrefix', value: ctx.answers.path || '/' } }], backendRefs: [{ name: nameOf(svc), port: Number(ctx.answers.port) }] }],
    });
    props.useHttproute = hidden('yes');
    words.unshift(`An HTTPRoute ${name} in ${ns}: ${host}${ctx.answers.path} through ${gref} to ${nameOf(svc)}:${ctx.answers.port}.`);
  } else {
    props.vs = hidden({
      hosts: [host], gateways: [`${gns}/${gname}`],
      http: [{ match: [{ uri: { prefix: ctx.answers.path || '/' } }], route: [{ destination: { host: `${nameOf(svc)}.${ns}.svc.cluster.local`, port: { number: Number(ctx.answers.port) } } }] }],
    });
    props.useVs = hidden('yes');
    const g = arr(snap.gateways).find((x) => nsOf(x) === gns && nameOf(x) === gname);
    const hosts = arr(obj(g && g.spec).servers).flatMap((sv) => arr(sv.hosts));
    words.unshift(`A VirtualService ${name} in ${ns} bound to the Istio Gateway ${gref}: ${host}${ctx.answers.path} to ${nameOf(svc)}:${ctx.answers.port}.`);
    if (hosts.length && !hosts.some((x) => x === '*' || x.endsWith(`/${host}`) || x === host || x.endsWith('/*') || (x.includes('*.') && host.endsWith(x.split('*')[1])))) words.push(`The gateway's servers do not list ${host} (${list(hosts)}).`);
  }
  words.push('DNS for the hostname, and its TLS certificate, are not made here.');
  return form(words.join(' '), props, req);
}

// ------------------------------------------------------------ allow --

// callers: the workloads in the mesh that could call a service, with
// their identity, and whether they were seen calling it.
function callers(snap, s, edges) {
  const cp = controlPlane(snap);
  const td = cp.trustDomain;
  const ws = workloadsOf(snap, cp).filter((w) => (w.proxied || w.ambient) && !(w.namespace === s.namespace && s.backing.some((b) => b.key === w.key)));
  return ws.map((w) => {
    const seen = edges.filter((e) => e.srcWorkload === w.name && e.srcNs === w.namespace && e.dstService === s.name);
    return { w, principal: `${td}/ns/${w.namespace}/sa/${w.serviceAccount}`, rps: seen.reduce((a, e) => a + e.rps, 0), seen: seen.length > 0 };
  });
}

async function allowForm(ctx, api) {
  const snap = await fresh(api);
  const s = serviceOf(snap, ctx.object);
  if (!s) return form('The service is not there.', { stop: yesField('Stop', 'Go back.') }, ['stop']);
  const live = await liveFor(api, s.pods, 3);
  const cs = callers(snap, s, live.edges);
  const allowedNow = new Set();
  for (const ap of s.aps) for (const r of arr(obj(ap.spec).rules)) for (const f of arr(r.from)) for (const p of arr(obj(f.source).principals)) allowedNow.add(p);
  const suggest = [...new Set([...cs.filter((c) => c.seen).map((c) => c.principal), ...allowedNow])];
  const same = cs.filter((c) => c.w.namespace === s.namespace).map((c) => c.principal);
  const def = suggest.length ? suggest : same;
  const seen = cs.filter((c) => c.seen).map((c) => `${c.w.name}.${c.w.namespace} (${rateWords(c.rps)})`);
  return form(`An ALLOW policy on ${s.name}'s pods (selector ${Object.entries(obj(obj(s.svc.spec).selector)).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'}): what it names may call it, everything else is denied. ${seen.length ? `Seen calling it live: ${list(seen)}.` : live.note ? `Live: ${live.note}.` : 'Nobody called it in the last 3 s.'} ${s.aps.length ? `Policies on it now: ${s.aps.map(nameOf).join(', ')}.` : 'No policy on it now: everybody may call it.'}`, {
    principals: { type: 'string', title: 'Identities (one a line)', 'x-multiline': true, 'x-mono': true, default: def.join('\n'), description: `Service accounts as SPIFFE names: ${controlPlane(snap).trustDomain}/ns/<namespace>/sa/<service account>; * patterns are fine.` },
    namespaces: { type: 'string', title: 'Whole namespaces (one a line)', 'x-multiline': true, 'x-mono': true, default: '', description: 'Every workload with a proxy in them.' },
    methods: { type: 'string', title: 'Only these methods', default: '', 'x-placeholder': 'GET, POST', 'x-mono': true, description: 'Empty: all.' },
    paths: { type: 'string', title: 'Only these paths', default: '', 'x-placeholder': '/api/*', 'x-mono': true, description: 'Empty: all. HTTP only.' },
    dryRun: { type: 'boolean', title: 'Dry run', description: 'Dry run first: log what it would deny (istio.io/dry-run), deny nothing', default: false },
  });
}

const lines = (v) => String(v || '').split(/\r?\n|,/).map((x) => x.trim()).filter(Boolean);
const glob = (pat, v) => pat === '*' || pat === v || (pat.startsWith('*') && v.endsWith(pat.slice(1))) || (pat.endsWith('*') && v.startsWith(pat.slice(0, -1)));

// allowPreview: who is allowed and who is denied once it is in force,
// those seen calling it first; the policy as JSON.
async function allowPreview(ctx, api) {
  const snap = await fresh(api);
  const s = serviceOf(snap, ctx.object);
  if (!s) return form('The service is not there.', { stop: yesField('Stop', 'Go back.') }, ['stop']);
  const ps = lines(ctx.answers.principals);
  const nss = lines(ctx.answers.namespaces);
  if (!ps.length && !nss.length) return form('It names nobody: it would allow nothing (deny everyone). Go back and name an identity or a namespace.', { stop: yesField('Allow nobody?', 'Deny everyone.') }, ['stop']);
  const live = await liveFor(api, s.pods, 3);
  const cs = callers(snap, s, live.edges);
  const ok = (c) => ps.some((p) => glob(p, c.principal)) || nss.some((n) => glob(n, c.w.namespace));
  const allowed = cs.filter(ok);
  const denied = cs.filter((c) => !ok(c)).sort((a, b) => b.rps - a.rps);
  const deniedLive = denied.filter((c) => c.seen);
  const methods = lines(ctx.answers.methods).map((m) => m.toUpperCase());
  const paths = lines(ctx.answers.paths);
  const from = [];
  if (ps.length) from.push({ source: { principals: ps } });
  if (nss.length) from.push({ source: { namespaces: nss } });
  const rule = { from };
  if (methods.length || paths.length) rule.to = [{ operation: { ...(methods.length ? { methods } : {}), ...(paths.length ? { paths } : {}) } }];
  const spec = { selector: { matchLabels: obj(obj(s.svc.spec).selector) }, action: 'ALLOW', rules: [rule] };
  const name = `allow-${s.name}`.slice(0, 63);
  const have = arr(snap.authorizationpolicies).find((a) => nsOf(a) === s.namespace && nameOf(a) === name);
  const words = [];
  words.push(`Allowed: ${allowed.length ? list(allowed.map((c) => `${c.w.name}.${c.w.namespace}`)) : 'no workload in the mesh now'}${nss.length ? ` and anything in ${nss.join(', ')}` : ''}${methods.length || paths.length ? `, only ${[methods.join('/'), paths.join(' ')].filter(Boolean).join(' on ')}` : ''}.`);
  words.push(`Denied (403, “RBAC: access denied”): ${denied.length ? list(denied.map((c) => `${c.w.name}.${c.w.namespace}${c.seen ? ` (calls it now, ${rateWords(c.rps)})` : ''}`), 8) : 'no other workload in the mesh'}; and every client without a proxy, which has no identity.`);
  if (s.mtls.mode !== 'STRICT') words.push(`${s.name}'s pods take plain text, too (${s.mtls.mode}): such a request has no identity, so it is denied.`);
  if (ctx.answers.dryRun) words.push('Dry run: it denies nothing; the proxies log what it would deny, and Enforce it turns it on.');
  const props = {
    apName: hidden(name),
    apCreate: hidden(have ? '' : 'yes'),
    apPatch: hidden(have ? 'yes' : ''),
    apSpec: hidden(spec),
    apAnnotations: hidden(ctx.answers.dryRun ? { 'istio.io/dry-run': 'true' } : have ? { 'istio.io/dry-run': null } : {}),
  };
  const req = [];
  if (deniedLive.length && !ctx.answers.dryRun) { props.deny = yesField(`Deny ${deniedLive.length === 1 ? 'a caller' : `${deniedLive.length} callers`} that call it now?`, `${list(deniedLive.map((c) => c.w.name))} would get 403. Or go back and add ${deniedLive.length === 1 ? 'it' : 'them'}, or choose Dry run.`); req.push('deny'); }
  return form(words.join(' '), props, req);
}

// ------------------------------------------------------------ fault --

async function faultForm(ctx, api) {
  const snap = await fresh(api);
  const s = serviceOf(snap, ctx.object);
  return form(`Tries out how ${nameOf(ctx.object)}'s clients cope: for 2 minutes, then it is put back by itself, however this ends. ${s && s.vs.length ? `Its VirtualService ${nameOf(s.vs[0])} gets it on each route.` : 'A VirtualService is made for it, and deleted after.'} Only clients with a proxy see it.`, {
    what: { type: 'string', title: 'What', enum: ['delay', 'abort', 'timeout', 'retries'], enumLabels: { delay: 'Delay: it answers late', abort: 'Abort: it fails with a status', timeout: 'Timeout: clients give up after', retries: 'Retries: clients retry failures' }, default: 'delay' },
    percent: { type: 'string', title: 'Of the requests (%)', enum: ['10', '25', '50', '100'], default: '50', 'x-mono': true, description: 'delay and abort.' },
    delay: { type: 'string', title: 'Delay', default: '2s', pattern: '^\\d+(\\.\\d+)?(ms|s)$', 'x-patternWords': 'like 500ms or 2s', 'x-mono': true },
    status: { type: 'string', title: 'Abort status', enum: ['503', '500', '502', '504', '429'], default: '503', 'x-mono': true },
    timeout: { type: 'string', title: 'Timeout', default: '1s', pattern: '^\\d+(\\.\\d+)?(ms|s)$', 'x-patternWords': 'like 500ms or 2s', 'x-mono': true },
    attempts: { type: 'string', title: 'Retry attempts', enum: ['1', '2', '3', '5'], default: '3', 'x-mono': true },
  }, ['what']);
}

const FAULT_KEYS = ['fault', 'timeout', 'retries'];

async function faultPlan(ctx, api) {
  const snap = await fresh(api);
  const svc = ctx.object;
  const s = serviceOf(snap, svc);
  const a = ctx.answers;
  const vs = s && s.vs.find(meshVs);
  const add = {};
  let words = '';
  if (a.what === 'delay') { add.fault = { delay: { percentage: { value: Number(a.percent) }, fixedDelay: a.delay } }; words = `${a.percent}% of requests wait ${a.delay}`; }
  else if (a.what === 'abort') { add.fault = { abort: { percentage: { value: Number(a.percent) }, httpStatus: Number(a.status) } }; words = `${a.percent}% of requests fail with ${a.status}`; }
  else if (a.what === 'timeout') { add.timeout = a.timeout; words = `clients give up after ${a.timeout}`; }
  else { add.retries = { attempts: Number(a.attempts), perTryTimeout: '2s', retryOn: '5xx,reset,connect-failure,retriable-4xx' }; words = `clients retry failed requests up to ${a.attempts} times`; }
  const before = vs ? arr(obj(vs.spec).http) : [];
  const http = vs && before.length ? before.map((r) => ({ ...r, ...add })) : [{ ...add, route: [{ destination: { host: nameOf(svc) } }] }];
  const until = new Date(Date.now() + 2 * 60 * 1000 + 30000).toISOString();
  return form(`${nameOf(svc)}: ${words}, for 2 minutes. ${vs ? `On ${before.length || 1} route${before.length === 1 ? '' : 's'} of ${nameOf(vs)}; its routes as they are now are kept in an annotation and put back after.` : `A VirtualService ${nameOf(svc)}, deleted after.`}`, {
    vsName: hidden(vs ? nameOf(vs) : nameOf(svc)),
    vsCreate: hidden(vs ? '' : 'yes'),
    vsPatch: hidden(vs ? 'yes' : ''),
    http: hidden(http),
    before: hidden(vs ? before : ''),
    until: hidden(until),
    summary: hidden(words),
  });
}

// removeFaultPlan: a VirtualService back without its faults: the routes
// Thatch kept in its annotation, else its routes without fault, timeout
// or retries that Thatch put in; one Thatch made for a fault is deleted.
async function removeFaultPlan(ctx) {
  const vs = ctx.object;
  const ann = obj(vs.metadata.annotations);
  if (ann[`${ANN}/made-for-fault`]) return form(`Thatch made ${nameOf(vs)} for a fault: it is deleted.`, { del: hidden('yes'), patch: hidden('') });
  let http;
  let how;
  if (ann[`${ANN}/fault-before`]) {
    try { http = JSON.parse(ann[`${ANN}/fault-before`]); how = 'its routes as they were before, from the annotation Thatch kept'; } catch { http = null; }
  }
  if (!http) { http = arr(obj(vs.spec).http).map((r) => { const x = { ...r }; delete x.fault; return x; }); how = 'its routes without their fault'; }
  return form(`${nameOf(vs)} gets ${how}.`, { http: hidden(http), del: hidden(''), patch: hidden('yes') });
}

// ------------------------------------------------------------ ports --

const GUESS = { 80: 'http', 8080: 'http', 8000: 'http', 3000: 'http', 5678: 'http', 9090: 'http', 443: 'https', 8443: 'https', 50051: 'grpc', 9000: 'grpc', 3306: 'mysql', 6379: 'redis', 27017: 'mongo', 5432: 'tcp', 53: 'udp' };

async function portsForm(ctx) {
  const svc = ctx.object;
  const props = {};
  arr(obj(svc.spec).ports).forEach((p, i) => {
    const now = protocolOf(p);
    props[`p${i}`] = { type: 'string', title: `Port ${p.port}${p.name ? ` (${p.name})` : ''}`, enum: PROTOCOLS, enumLabels: { http: 'HTTP/1.1', http2: 'HTTP/2', https: 'HTTPS (TLS, passed through)', grpc: 'gRPC', 'grpc-web': 'gRPC-Web', tcp: 'TCP (opaque)', tls: 'TLS (opaque)', mongo: 'MongoDB', mysql: 'MySQL', redis: 'Redis', udp: 'UDP' }, default: now || GUESS[p.port] || (p.protocol === 'UDP' ? 'udp' : 'tcp'), 'x-mono': true, description: now ? `Now ${now}${p.appProtocol ? ' (appProtocol)' : ' (by its name)'}.` : 'Now unknown: Istio sniffs the protocol, and treats it as TCP when unsure.' };
  });
  return form('Istio reads a port\'s protocol from its appProtocol, or from its name (http-…, grpc-…). This sets appProtocol and leaves the names, which other objects may refer to.', props);
}

async function portsPlan(ctx) {
  const svc = ctx.object;
  const ports = arr(obj(svc.spec).ports).map((p, i) => ({ ...p, appProtocol: ctx.answers[`p${i}`] || p.appProtocol }));
  return form(`appProtocol: ${ports.map((p) => `${p.port} ${p.appProtocol}`).join(', ')}.`, { ports: hidden(ports) });
}

export const steps = {
  restartPlan, restartForm, rolloutCheck,
  joinForm, joinPlan, revisionForm, revisionPlan,
  mtlsCheck, mtlsVerify,
  canaryForm, canaryPlan, shiftForm, shiftPlan, shiftCheck, rollbackPlan,
  exposeForm, exposePlan,
  allowForm, allowPreview,
  faultForm, faultPlan, removeFaultPlan,
  portsForm, portsPlan,
};

