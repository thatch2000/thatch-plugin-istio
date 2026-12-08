// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// npm run build: the plugin's package, dist/<id>-<version>.thatch, a zip
// with thatch-plugin.json at its root, the code its main names and what
// that imports (src/), and the licence. It refuses a manifest whose
// version is not package.json's, or whose main is not in the package.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zip } from './zip.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// files are what the package holds: [{ name, data }], sorted.
export function files(root = ROOT) {
  const m = JSON.parse(fs.readFileSync(path.join(root, 'thatch-plugin.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (m.version !== pkg.version) throw new Error(`thatch-plugin.json's version ${m.version} is not package.json's ${pkg.version}`);
  const out = [{ name: 'thatch-plugin.json', data: fs.readFileSync(path.join(root, 'thatch-plugin.json')) }];
  for (const f of ['LICENSE', 'README.md']) if (fs.existsSync(path.join(root, f))) out.push({ name: f, data: fs.readFileSync(path.join(root, f)) });
  const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((d) => {
    const rel = `${dir}/${d.name}`;
    if (d.isDirectory()) return walk(rel);
    return /\.(js|css|svg|png|json)$/.test(d.name) && !/\.test\.js$/.test(d.name) ? [{ name: rel, data: fs.readFileSync(path.join(root, rel)) }] : [];
  });
  out.push(...walk('src'));
  if (m.main && !out.some((f) => f.name === m.main)) throw new Error(`main ${m.main} is not in the package`);
  // In code point order, not the locale's: the same anywhere.
  const order = (a, b) => (a.name === 'thatch-plugin.json' ? -1 : b.name === 'thatch-plugin.json' ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { manifest: m, files: out.sort(order) };
}

export function build(root = ROOT, outDir = path.join(root, 'dist')) {
  const { manifest, files: fs_ } = files(root);
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, `${manifest.id}-${manifest.version}.thatch`);
  fs.writeFileSync(out, zip(fs_));
  return { out, count: fs_.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { out, count } = build();
  const sum = crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex');
  console.log(`${path.relative(process.cwd(), out)}: ${count} files, ${fs.statSync(out).size} bytes, SHA-256 ${sum}`);
}
