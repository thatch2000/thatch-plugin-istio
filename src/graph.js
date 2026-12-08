// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// The traffic graph: workloads and services as nodes; edges from the
// configuration (a service to the pods behind it, with its routes'
// weights; who may call it by its AuthorizationPolicies) and from live
// traffic (requests per second and errors between them). laid out in
// layers, left to right, by our own small layered layout (no library).

import { arr, labelsOf, matches, nameOf, nsOf, obj, shortHost } from './k8s.js';
import { controlPlane, inMesh, namespaceMode, workloadState, workloads as workloadsOf } from './mesh.js';
import { destinations, policyApplies, services as servicesOf } from './services.js';

const wid = (ns, name) => `w:${ns}/${name}`;
const sid = (ns, name) => `s:${ns}/${name}`;

// topology: nodes and edges of a namespace ('' for all in the mesh), with
// live edges merged in when given.
export function topology(snap, { ns = '', live = null, showAllowed = true } = {}) {
  const cp = controlPlane(snap);
  const ws = workloadsOf(snap, cp);
  const svcs = servicesOf(snap, cp);
  const nsm = new Map(arr(snap.namespaces).map((n) => [nameOf(n), namespaceMode(n, cp)]));
  const scope = (n) => (ns ? n === ns : (nsm.get(n) && inMesh(nsm.get(n))) || ws.some((w) => w.namespace === n && w.proxied));
  const nodes = new Map();
  const edges = new Map();
  const addW = (w) => {
    const id = wid(w.namespace, w.name);
    if (!nodes.has(id)) {
      const st = workloadState(w);
      nodes.set(id, { id, type: /gateway/.test(w.name) && w.labels.istio ? 'gateway' : 'workload', ns: w.namespace, name: w.name, kind: w.kind, label: w.name, sub: `${w.kind === 'Deployment' ? '' : `${w.kind} · `}${w.pods.length} pod${w.pods.length === 1 ? '' : 's'}${w.labels.version ? ` · ${w.labels.version}` : ''}`, tone: st.tone, proxied: w.proxied > 0, ambient: w.ambient > 0, state: st.label, version: w.labels.version || '' });
    }
    return id;
  };
  const addS = (s) => {
    const id = sid(s.namespace, s.name);
    if (!nodes.has(id)) nodes.set(id, { id, type: 'service', ns: s.namespace, name: s.name, label: s.name, sub: s.ports.map((p) => `${p.port}${p.proto ? `/${p.proto}` : ''}`).join(' '), tone: s.pods.length ? 'good' : 'bad', routed: s.vs.length > 0 || s.meshRoutes.length > 0 });
    return id;
  };
  const addE = (from, to, kind, extra = {}) => {
    const k = `${from}>${to}>${kind}`;
    if (!edges.has(k)) edges.set(k, { id: k, from, to, kind, ...extra });
    else Object.assign(edges.get(k), extra);
    return edges.get(k);
  };

  // config: a service to its workloads, with the routes' weights by version
  for (const s of svcs.filter((x) => scope(x.namespace))) {
    if (!s.pods.length && !s.vs.length) continue;
    const sId = addS(s);
    const weights = new Map(); // workload key → weight
    const vs = s.vs[0];
    if (vs && s.dr) {
      for (const route of arr(obj(vs.spec).http).slice(0, 1)) {
        for (const d of destinations(route, nsOf(vs))) {
          if (d.host !== s.host) continue;
          const sub = arr(s.dr.spec.subsets).find((x) => x.name === d.subset);
          for (const w of s.backing) if (!sub || w.pods.some((p) => matches(obj(sub.labels), labelsOf(p.pod)))) weights.set(w.key, (weights.get(w.key) || 0) + (d.weight ?? 100));
        }
      }
    }
    for (const w of s.backing) {
      const wId = addW(w);
      addE(sId, wId, 'backs', { weight: weights.size ? (weights.get(w.key) ?? 0) : null });
    }
  }
  // config: who may call a service, by its ALLOW policies
  if (showAllowed) {
    const bySa = new Map();
    for (const w of ws) { const k = `${w.namespace}/${w.serviceAccount}`; if (!bySa.has(k)) bySa.set(k, []); bySa.get(k).push(w); }
    for (const s of svcs.filter((x) => scope(x.namespace))) {
      for (const ap of s.aps.filter((a) => (obj(a.spec).action || 'ALLOW') === 'ALLOW')) {
        for (const rule of arr(obj(ap.spec).rules)) {
          for (const f of arr(rule.from)) {
            const src = obj(f.source);
            const callers = [];
            for (const p of arr(src.principals)) {
              const m = /\/ns\/([^/]+)\/sa\/([^/]+)$/.exec(p);
              if (m && !m[1].includes('*') && !m[2].includes('*')) callers.push(...(bySa.get(`${m[1]}/${m[2]}`) || []));
            }
            for (const n of arr(src.namespaces)) if (!n.includes('*')) callers.push(...ws.filter((w) => w.namespace === n && !s.backing.includes(w)));
            for (const c of callers.slice(0, 12)) addE(addW(c), addS(s), 'allowed', { policy: `${nsOf(ap)}/${nameOf(ap)}` });
          }
        }
      }
    }
  }
  // live
  if (live) {
    for (const e of arr(live)) {
      if (ns && e.srcNs !== ns && e.dstServiceNs !== ns && e.dstNs !== ns) continue;
      const src = e.srcWorkload === 'unknown' ? 'x:unknown' : wid(e.srcNs, e.srcWorkload);
      if (src === 'x:unknown' && !nodes.has(src)) nodes.set(src, { id: src, type: 'external', ns: '', name: 'unknown', label: 'unknown', sub: 'no proxy, no identity', tone: 'off' });
      if (!nodes.has(src) && e.srcWorkload !== 'unknown') { const w = ws.find((x) => x.namespace === e.srcNs && x.name === e.srcWorkload); if (w) addW(w); else nodes.set(src, { id: src, type: 'workload', ns: e.srcNs, name: e.srcWorkload, label: e.srcWorkload, sub: e.srcNs, tone: 'off' }); }
      const svc = svcs.find((x) => x.name === e.dstService && x.namespace === e.dstServiceNs);
      const dst = svc ? addS(svc) : (() => { const id = `e:${e.dstHost || e.dstService}`; if (!nodes.has(id)) nodes.set(id, { id, type: 'external', ns: '', name: e.dstService, label: shortHost(e.dstHost || e.dstService), sub: 'outside the mesh', tone: 'off' }); return id; })();
      const a = addE(src, dst, 'traffic');
      accumulate(a, e);
      if (e.dstWorkload && e.dstWorkload !== 'unknown') {
        const w = ws.find((x) => x.namespace === e.dstNs && x.name === e.dstWorkload);
        const wId = w ? addW(w) : wid(e.dstNs, e.dstWorkload);
        const b = addE(dst, wId, 'backs');
        accumulate(b, e, true);
      }
    }
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()].filter((e) => nodes.has(e.from) && nodes.has(e.to)) };
}

function accumulate(edge, e, inner = false) {
  edge.rps = (edge.rps || 0) + e.rps;
  edge.err = (edge.err || 0) + e.err;
  edge.live = true;
  if (!inner) { edge.mtls = edge.mtls || e.mtls; edge.plain = edge.plain || e.plain; }
  edge.codes = edge.codes || {};
  for (const [c, v] of Object.entries(e.codes)) edge.codes[c] = (edge.codes[c] || 0) + v;
}

// ------------------------------------------------------------ layout --

// layout places the nodes in layers, left to right: a node's layer is the
// longest path to it from a node nothing points at; within a layer, nodes
// are ordered by the mean position of their neighbours (a few sweeps), to
// cross fewer edges. { nodes: [{ …, x, y, w, h, layer }], edges: [{ …,
// d (an SVG path), mx, my (its middle) }], width, height }.
export function layout(g, { nodeW = 188, nodeH = 46, gapX = 120, gapY = 22, pad = 24 } = {}) {
  const ids = g.nodes.map((n) => n.id);
  const out = new Map(ids.map((id) => [id, []]));
  const inn = new Map(ids.map((id) => [id, []]));
  for (const e of g.edges) { if (e.from === e.to) continue; out.get(e.from).push(e.to); inn.get(e.to).push(e.from); }
  // break cycles: drop edges to a node on the current DFS path
  const back = new Set();
  const state = new Map();
  const dfs = (v) => {
    state.set(v, 1);
    for (const w of out.get(v)) {
      if (state.get(w) === 1) back.add(`${v}>${w}`);
      else if (!state.get(w)) dfs(w);
    }
    state.set(v, 2);
  };
  for (const id of ids.slice().sort((a, b) => inn.get(a).length - inn.get(b).length)) if (!state.get(id)) dfs(id);
  const fwd = (v) => out.get(v).filter((w) => !back.has(`${v}>${w}`));
  // longest path layering
  const layer = new Map();
  const visit = (v, seen = new Set()) => {
    if (layer.has(v)) return layer.get(v);
    if (seen.has(v)) return 0;
    seen.add(v);
    const preds = inn.get(v).filter((u) => !back.has(`${u}>${v}`));
    const l = preds.length ? Math.max(...preds.map((u) => visit(u, seen) + 1)) : 0;
    layer.set(v, l);
    return l;
  };
  for (const id of ids) visit(id);
  // services sit between their callers and their pods: a service whose
  // only neighbours are its workloads goes one left of them
  const layers = [];
  for (const id of ids) { const l = layer.get(id); (layers[l] = layers[l] || []).push(id); }
  for (let i = 0; i < layers.length; i++) layers[i] = (layers[i] || []).sort();
  const pos = new Map();
  const setPos = () => layers.forEach((l) => l.forEach((id, i) => pos.set(id, i)));
  setPos();
  const bary = (id, nbrs) => { const ps = nbrs.map((n) => pos.get(n)).filter((x) => x !== undefined); return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : pos.get(id); };
  for (let sweep = 0; sweep < 6; sweep++) {
    const down = sweep % 2 === 0;
    const order = down ? layers.map((_, i) => i) : layers.map((_, i) => layers.length - 1 - i);
    for (const i of order) {
      const l = layers[i];
      const key = new Map(l.map((id) => [id, bary(id, down ? inn.get(id) : out.get(id))]));
      l.sort((a, b) => key.get(a) - key.get(b) || a.localeCompare(b));
      setPos();
    }
  }
  const tallest = Math.max(1, ...layers.map((l) => l.length));
  const height = pad * 2 + tallest * nodeH + (tallest - 1) * gapY;
  const nodes = g.nodes.map((n) => {
    const l = layer.get(n.id);
    const col = layers[l];
    const i = col.indexOf(n.id);
    const colH = col.length * nodeH + (col.length - 1) * gapY;
    return { ...n, layer: l, w: nodeW, h: nodeH, x: pad + l * (nodeW + gapX), y: Math.round((height - colH) / 2 + i * (nodeH + gapY)) };
  });
  const at = new Map(nodes.map((n) => [n.id, n]));
  // labels go in the middle of their edge, or further along it where
  // another label is in the way
  const placed = [];
  const free = (x, y) => !placed.some(([px, py]) => Math.abs(px - x) < 110 && Math.abs(py - y) < 20);
  const bez = (p0, p1, p2, p3, t) => (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3;
  const edges = g.edges.map((e) => {
    const a = at.get(e.from);
    const b = at.get(e.to);
    let d;
    let mx;
    let my;
    if (b.layer > a.layer) {
      const x1 = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const x2 = b.x - 6;
      const y2 = b.y + b.h / 2;
      const c = Math.max(40, (x2 - x1) / 2);
      d = `M${x1},${y1} C${x1 + c},${y1} ${x2 - c},${y2} ${x2},${y2}`;
      for (const t of [0.5, 0.32, 0.68, 0.2, 0.8]) {
        mx = bez(x1, x1 + c, x2 - c, x2, t);
        my = bez(y1, y1, y2, y2, t);
        if (free(mx, my)) break;
      }
    } else {
      // backwards or in the same layer: around below
      const x1 = a.x + a.w / 2;
      const y1 = a.y + a.h;
      const x2 = b.x + b.w / 2;
      const y2 = b.y + b.h + 6;
      const dip = Math.max(y1, y2) + 36;
      d = `M${x1},${y1} C${x1},${dip} ${x2},${dip} ${x2},${y2}`;
      mx = (x1 + x2) / 2;
      my = dip - 8;
    }
    placed.push([mx, my]);
    return { ...e, d, mx, my };
  });
  const width = pad * 2 + layers.length * nodeW + Math.max(0, layers.length - 1) * gapX;
  return { nodes, edges, width, height: height + 40 };
}

// rateWords: 12.3/s, 0.4/s, <0.1/s.
export const rateWords = (r) => (r >= 100 ? `${Math.round(r)}/s` : r >= 0.1 ? `${r.toFixed(1)}/s` : r > 0 ? '<0.1/s' : '0/s');
export const pctWords = (x) => (x >= 0.1 ? `${Math.round(x * 100)}%` : x > 0 ? `${(x * 100).toFixed(1)}%` : '0%');

export { policyApplies };
