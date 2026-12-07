import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { findPackageDir, loadToolchain } from '../dist/node/toolchain.js';
import { collectInstalledPackages, mappedToolchain } from '../dist/node/windows-toolchain.js';

function manifest(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

test('The toolchain mirror maps every entry and preserves its actual installed package edges', () => {
  const original = loadToolchain();
  const graph = collectInstalledPackages(original.root, manifest, findPackageDir, ['npm']);
  const app = graph.find(({ source }) => source === original.root);
  assert.ok(app);
  assert.ok(app.imports.has('vite'));
  assert.ok(app.imports.has('@atd/ui'));
  assert.ok(!app.imports.has('npm'));
  const ui = graph.find(({ source }) => source === app.imports.get('@atd/ui'));
  assert.ok(ui.imports.has('@types/react'));
  assert.ok(ui.imports.has('@types/react-dom'));
  const platformCompiler = graph.find(
    ({ source }) => path.dirname(path.dirname(original.tsc)) === source,
  );
  assert.ok(platformCompiler);
  const root = path.resolve('test-copy');
  const packages = new Map(graph.map(({ source }, i) => [source, path.join(root, String(i))]));
  const mapped = mappedToolchain(original, { root, packages });
  assert.deepEqual(mapped.readRoots, [root]);
  assert.equal(
    mapped.tsc,
    path.join(packages.get(platformCompiler.source), 'lib', path.basename(original.tsc)),
  );
  assert.ok(
    mapped.cssAliases.every(({ file }) => path.relative(root, file).split(path.sep)[0] !== '..'),
  );
});

test('The pinned npm graph reaches bundled dependency sources', () => {
  const npm = loadToolchain().npm;
  const graph = collectInstalledPackages(npm.dir, manifest, findPackageDir);
  const installed = graph.find(({ source }) => source === npm.dir);
  assert.ok(installed);
  assert.ok(installed.imports.has('@npmcli/arborist'));
  assert.ok(graph.some(({ source }) => source === installed.imports.get('@npmcli/arborist')));
});
