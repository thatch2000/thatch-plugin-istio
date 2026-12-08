// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// The manifest against the code, and what the plugin may and may not do.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { steps, values, views } from '../src/main.js';

const root = new URL('..', import.meta.url).pathname;
const read = (p) => readFileSync(join(root, p), 'utf8');
const manifest = JSON.parse(read('thatch-plugin.json'));
const pkg = JSON.parse(read('package.json'));
const c = manifest.contributions;

const walk = (o, f) => { if (Array.isArray(o)) o.forEach((x) => walk(x, f)); else if (o && typeof o === 'object') { f(o); Object.values(o).forEach((x) => walk(x, f)); } };
const sources = (dir) => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.js') ? [join(dir, e.name)] : []));

test('the manifest is the package’s, for Thatch 0.4', () => {
  assert.equal(manifest.id, 'maltej.istio');
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.license, 'Apache-2.0');
  assert.equal(manifest.engines.thatch, '>=0.4.0');
  assert.deepEqual(manifest.activation.apiGroups, ['networking.istio.io', 'security.istio.io', 'telemetry.istio.io']);
  assert.ok(existsSync(join(root, manifest.main)));
});

test('the committed manifest is what scripts/manifest.js writes', async () => {
  const { text } = await import('../scripts/manifest.js');
  assert.equal(read('thatch-plugin.json'), text, 'run npm run manifest');
});

test('every step, view and value the manifest names is in the code', () => {
  walk(manifest, (o) => {
    if (typeof o.schemaFrom === 'string') assert.equal(typeof steps[o.schemaFrom], 'function', `step ${o.schemaFrom}`);
    if (typeof o.view === 'string') assert.equal(typeof views[o.view], 'function', `view ${o.view}`);
    if (typeof o.value === 'string') assert.equal(typeof values[o.value], 'function', `value ${o.value}`);
  });
});

test('every action and flow the code points to is in the manifest', () => {
  const actions = new Set(c.actions.map((a) => a.id));
  const flows = new Set(c.flows.map((f) => f.id));
  for (const f of c.flows) for (const s of f.steps) if (s.action) assert.ok(actions.has(s.action), `flow ${f.id}: ${s.action}`);
  for (const file of sources('src')) {
    const text = read(file);
    for (const [, id] of text.matchAll(/\baction: '([a-z-]+)'/g)) assert.ok(actions.has(id), `${file}: action ${id}`);
    for (const [, id] of text.matchAll(/\bflow: '([a-z-]+)'/g)) assert.ok(flows.has(id), `${file}: flow ${id}`);
    for (const [, id] of text.matchAll(/'flow\/([a-z-]+)'/g)) assert.ok(flows.has(id), `${file}: flow ${id}`);
  }
});

test('it reads no Secret, and writes nothing cluster-wide', () => {
  const kube = manifest.permissions.kube;
  for (const r of kube) {
    assert.ok(!r.resources.some((x) => /^secrets/.test(x) || x === '*'), `secrets in ${JSON.stringify(r)}`);
    assert.ok(r.group !== '*');
  }
  const writes = kube.filter((r) => r.verbs.some((v) => !['get', 'list', 'watch'].includes(v)));
  for (const r of writes) {
    assert.ok(!['rbac.authorization.k8s.io', 'apiextensions.k8s.io', 'admissionregistration.k8s.io'].includes(r.group), `writes ${r.group}`);
    assert.ok(!r.resources.some((x) => /clusterroles|customresourcedefinitions|nodes/.test(x)));
  }
});

test('the proxy paths are read only: GET, never a POST to Envoy’s admin', () => {
  const proxy = manifest.permissions.kube.filter((r) => r.resources.some((x) => x.endsWith('/proxy')));
  assert.ok(proxy.length);
  for (const r of proxy) assert.deepEqual(r.verbs, ['get']);
  for (const file of sources('src')) {
    const text = read(file);
    assert.ok(!/quitquitquit|reset_counters|\/logging|healthcheck\/fail|drain_listeners/.test(text), `${file} names an Envoy admin write`);
    for (const [m] of text.matchAll(/method: '([A-Z]+)'/g)) assert.equal(m, "method: 'GET'", `${file}: ${m}`);
  }
});

test('no skill: Claude reaches the plugin through its actions and flows', () => {
  assert.equal(c.skills, undefined);
  assert.ok(!existsSync(join(root, 'skills')));
  for (const a of c.actions) assert.ok(a.description && a.description.length > 60, `${a.id} needs a description Claude can act on`);
  for (const f of c.flows) assert.ok(f.description && f.description.length > 40, `${f.id} needs a description`);
});

test('everything is English, and every source says its license', () => {
  const files = [...sources('src'), ...sources('test'), ...sources('scripts'), 'thatch-plugin.json', 'README.md'].filter((f) => existsSync(join(root, f)) && f !== 'test/manifest.test.js');
  // umlauts and common German words (this file, which names them, aside)
  const german = new RegExp(['[\u00e4\u00f6\u00fc\u00df\u00c4\u00d6\u00dc]', ...['und', 'nicht', 'oder', 'werden', 'wird', 'eine', 'einen', 'dieser', 'diese', 'auch', 'noch', 'schon', 'bitte', 'Fehler'].map((w) => `\\b${w}\\b`)].join('|'));
  for (const f of files) {
    const text = read(f);
    const m = text.match(german);
    assert.ok(!m, `${f}: “${m && m[0]}”`);
    if (f.endsWith('.js') && !f.startsWith('test/fixtures')) assert.match(text, /SPDX-License-Identifier: Apache-2.0/, f);
  }
});
