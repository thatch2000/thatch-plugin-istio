// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// What every view of the plugin does: read the snapshot, draw, redraw
// when the host gives new props or the person changes something, read
// again every so often, and say a failure in words.

import { cached, forget } from '../load.js';
import { empty, h, mount, svgIcon } from '../ui.js';

// view makes a view of the host's kind: (root, props, api) → { update,
// dispose }. spec: { state: initial local state, load(api, props, state)
// → data (the snapshot by default), draw(ctx) → nodes, every: ms }. ctx:
// { props, data, state, set(patch), api, reload() }.
export function view(spec) {
  return (root, props0, api) => {
    let props = props0 || {};
    let data = null;
    let err = '';
    const state = { ...(spec.state ? spec.state(props) : {}) };
    let alive = true;
    const set = (patch) => { Object.assign(state, typeof patch === 'function' ? patch(state) : patch); m.redraw(); };
    const ctx = () => ({ props, data, state, set, api, reload, err });
    const m = mount(root, () => {
      if (err && !data) return empty('Thatch could not read the mesh', err);
      if (!data) return loading();
      try { return spec.draw(ctx()); } catch (e) { console.error(e); return empty('This view failed', e.message); }
    });
    async function reload(fresh = false) {
      if (fresh) forget();
      try {
        const d = spec.load ? await spec.load(api, props, state) : await cached(api);
        if (!alive) return;
        data = d;
        err = '';
      } catch (e) {
        err = e.message || String(e);
      }
      if (alive) m.redraw();
    }
    m.redraw();
    reload();
    const t = spec.every ? setInterval(() => reload(true), spec.every) : null;
    if (spec.start) spec.start(ctx());
    return {
      update(p) { const nsChanged = (p && p.ns) !== props.ns; props = p || {}; if (spec.onProps) spec.onProps(ctx(), nsChanged); m.redraw(); if (nsChanged || (p && p.object)) reload(); },
      dispose() { alive = false; if (t) clearInterval(t); if (spec.stop) spec.stop(ctx()); },
    };
  };
}

export const loading = () => h('div.i-empty', h('div.i-row.i-muted', svgIcon('refresh', 13, 'i-spin'), 'Reading the mesh…'));

// nsOfProps: the namespace a view is for ('' for all).
export const nsProp = (props) => (props && (props.ns ?? (props.object && props.object.metadata && props.object.metadata.namespace))) || '';
