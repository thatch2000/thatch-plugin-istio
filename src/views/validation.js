// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// The Validation page: every finding of the plugin's analysis, like
// istioctl analyze, with what it means, the objects it is about, and the
// fix: the action on the object's page, or a flow.

import { counts, inNamespace, validate } from '../validate.js';
import { card, chip, empty, go, h, link, search, segmented, SEVERITY, svgIcon } from '../ui.js';
import { view } from './common.js';

const ICON = { error: 'alert', warning: 'alert', info: 'info' };

// ACTION_WORDS: where an action is, for a fix's button.
const fixButton = (api, f) => {
  if (!f.fix) return null;
  const run = (e) => {
    e.stopPropagation();
    if (f.fix.flow) go(api, `flow/${f.fix.flow}`);
    else if (f.fix.target) api.navigate(f.fix.target).catch(() => {});
  };
  return h('button.i-btn.small', { on: { click: run }, title: f.fix.flow ? 'Starts the flow' : `Opens ${f.fix.target.kind} ${f.fix.target.name}, where the action “${f.fix.label}” is` }, svgIcon(f.fix.flow ? 'play' : 'arrow', 12), f.fix.label);
};

// findingRow draws one finding.
export function findingRow(api, f, { compact = false } = {}) {
  return h('div.i-finding', { class: compact ? 'click' : '', on: compact ? { click: () => go(api, 'page/validation') } : null },
    h('span.sev', { class: f.severity, title: SEVERITY[f.severity] }, svgIcon(ICON[f.severity], 15)),
    h('div.i-grow', h('div.i-finding-title', f.title)),
    h('div.i-row', { style: { flexWrap: 'nowrap' } }, f.namespace ? chip(f.namespace, 'mono') : null, chip(f.code, 'code', f.code.startsWith('IST') ? 'istioctl analyze’s code for the same check' : 'A check of the plugin’s own')),
    compact ? null : h('div.i-finding-text', f.text),
    compact ? null : h('div.i-finding-objs',
      ...f.objects.map((o) => h('span', h('span.kind', o.kind), link(api, o, o.name))),
      h('span.i-grow'),
      fixButton(api, f)),
  );
}

export const validation = view({
  every: 30000,
  state: () => ({ sev: 'all', q: '' }),
  draw({ data: snap, props, state, set, api }) {
    const all = inNamespace(validate(snap), props.ns || '');
    const c = counts(all);
    const q = state.q.trim().toLowerCase();
    const shown = all.filter((f) => (state.sev === 'all' || f.severity === state.sev)
      && (!q || [f.title, f.text, f.code, f.namespace, ...f.objects.map((o) => o.name)].join(' ').toLowerCase().includes(q)));
    const head = h('div.i-spread',
      segmented([['all', 'All', all.length], ['error', 'Errors', c.error], ['warning', 'Warnings', c.warning], ['info', 'Info', c.info]], state.sev, (v) => set({ sev: v }), { label: 'Severity' }),
      search(state.q, (v) => set({ q: v }), 'Filter by object, code, words…'));
    const body = shown.length ? card('flat', shown.map((f) => findingRow(api, f)))
      : card('', all.length ? empty('No finding matches', 'Clear the filter to see all.')
        : empty('The mesh looks right', `The plugin checked ${props.ns ? `${props.ns}’s` : 'the cluster’s'} Istio objects against the pods and services: routes, subsets, gateways, mTLS, authorization, injection and proxy versions. Nothing is wrong.`));
    const note = h('div.i-note.info', svgIcon('info', 14), h('span', 'Worked out in Thatch from the objects, like ', h('b', 'istioctl analyze'), ': codes IST0xxx are istioctl’s for the same check, MESH0xx are the plugin’s own (STRICT with clients without a proxy, mTLS turned off towards STRICT pods, a JWT nobody requires). It reads what you may read; a namespace you cannot list is not checked.'));
    return [head, body, note];
  },
});
