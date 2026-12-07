import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { prepareStaging } from '../dist/node/staging.js';
import { findPackageDir, loadToolchain } from '../dist/node/toolchain.js';
import { PLUGIN_TYPECHECK } from '../dist/node/typecheck.js';
import { materializeWindowsToolchain } from '../dist/node/windows-toolchain-copy.js';
import { collectInstalledPackages, mappedToolchain } from '../dist/node/windows-toolchain.js';

const exec = promisify(execFile);

function fixture(t) {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), 'atd-toolchain-copy-')),
  );
  const envKey = process.platform === 'win32' ? 'LOCALAPPDATA' : 'TMPDIR';
  const previous = process.env[envKey];
  process.env[envKey] = root;
  t.after(() => {
    if (previous === undefined) delete process.env[envKey];
    else process.env[envKey] = previous;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return root;
}

function packageFixture(root, name) {
  const source = path.join(root, name);
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ name }));
  return { source, imports: new Map() };
}

test('The snapshot uses new physical files and junctions confined to its own graph', (t) => {
  const root = fixture(t);
  const app = packageFixture(root, 'app');
  const dependency = packageFixture(root, 'dependency');
  app.imports.set('@atd-test/dep', dependency.source);
  dependency.imports.set('app', app.source);
  const storeFile = path.join(root, 'store.js');
  const sourceFile = path.join(dependency.source, 'index.js');
  fs.writeFileSync(storeFile, 'module.exports = 1;\n');
  fs.linkSync(storeFile, sourceFile);
  fs.symlinkSync(dependency.source, path.join(app.source, 'alias'), 'junction');
  const sourceStat = fs.statSync(sourceFile, { bigint: true });
  assert.equal(sourceStat.nlink, 2n);

  const first = materializeWindowsToolchain([app, dependency]);
  const appCopy = first.packages.get(app.source);
  const dependencyCopy = first.packages.get(dependency.source);
  const copiedFile = path.join(dependencyCopy, 'index.js');
  const copyStat = fs.statSync(copiedFile, { bigint: true });
  assert.notDeepEqual([copyStat.dev, copyStat.ino], [sourceStat.dev, sourceStat.ino]);
  assert.equal(copyStat.nlink, 1n);
  assert.equal(fs.statSync(storeFile, { bigint: true }).mode, sourceStat.mode);
  assert.equal(fs.realpathSync.native(path.join(appCopy, 'alias')), dependencyCopy);
  assert.equal(
    fs.realpathSync.native(path.join(appCopy, 'node_modules', '@atd-test', 'dep')),
    dependencyCopy,
  );
  assert.equal(fs.realpathSync.native(path.join(dependencyCopy, 'node_modules', 'app')), appCopy);

  const reused = materializeWindowsToolchain([dependency, app]);
  assert.equal(reused.root, first.root);
  assert.equal(fs.statSync(copiedFile, { bigint: true }).ino, copyStat.ino);

  fs.writeFileSync(storeFile, 'module.exports = 2;\n');
  const second = materializeWindowsToolchain([app, dependency]);
  assert.notEqual(second.root, first.root);
  assert.equal(fs.readFileSync(copiedFile, 'utf8'), 'module.exports = 1;\n');
  assert.equal(
    fs.readFileSync(path.join(second.packages.get(dependency.source), 'index.js'), 'utf8'),
    'module.exports = 2;\n',
  );
});

test('A source change during copying discards the unpublished directory and permits retry', (t) => {
  const root = fixture(t);
  const app = packageFixture(root, 'app');
  const source = path.join(app.source, 'source.js');
  const initial = 'module.exports = 1;\n';
  const updated = 'module.exports = 2;\n';
  fs.writeFileSync(source, initial);
  const write = fs.writeFileSync;
  let attempts = 0;
  const mock = t.mock.method(fs, 'writeFileSync', (target, ...args) => {
    if (path.basename(target) === 'package.json') {
      attempts += 1;
      write(source, attempts % 2 === 1 ? updated : initial);
    }
    return write(target, ...args);
  });
  assert.throws(
    () => materializeWindowsToolchain([app]),
    /toolchain source changed during publication/i,
  );
  mock.mock.restore();
  assert.equal(attempts, 2);
  assert.deepEqual(fs.readdirSync(path.join(root, 'atd-toolchains-v1')), []);
  let changed = false;
  t.mock.method(fs, 'writeFileSync', (target, ...args) => {
    if (!changed && path.basename(target) === 'package.json') {
      changed = true;
      write(source, updated);
    }
    return write(target, ...args);
  });
  const snapshot = materializeWindowsToolchain([app]);
  assert.ok(changed);
  assert.equal(
    fs.readFileSync(path.join(snapshot.packages.get(app.source), 'source.js'), 'utf8'),
    updated,
  );
});

test('Concurrent processes publish one complete snapshot', { timeout: 30_000 }, async (t) => {
  const root = fixture(t);
  const app = packageFixture(root, 'app');
  const data = Buffer.alloc(16 * 1024 * 1024, 0x7a);
  fs.writeFileSync(path.join(app.source, 'payload'), data);
  const entry = new URL('../dist/node/windows-toolchain-copy.js', import.meta.url).href;
  const script = `
    import { materializeWindowsToolchain } from ${JSON.stringify(entry)};
    console.log(materializeWindowsToolchain([
      { source: ${JSON.stringify(app.source)}, imports: new Map() },
    ]).root);
  `;
  const results = await Promise.allSettled(
    Array.from({ length: 3 }, () =>
      exec(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: root,
        timeout: 20_000,
        windowsHide: true,
      }),
    ),
  );
  const roots = results.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value.stdout.trim();
  });
  const first = roots[0];
  assert.ok(first);
  assert.deepEqual(roots, [first, first, first]);
  assert.deepEqual(fs.readdirSync(path.dirname(first)), [path.basename(first)]);
  assert.deepEqual(fs.readFileSync(path.join(first, 'p0', 'payload')), data);
});

test('The mirror rejects source junctions outside the graph and invalid cache files', (t) => {
  const root = fixture(t);
  const app = packageFixture(root, 'app');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  const sourceLink = path.join(app.source, 'outside');
  fs.symlinkSync(outside, sourceLink, 'junction');
  assert.throws(() => materializeWindowsToolchain([app]), /link leaves the resolved package graph/);
  fs.rmSync(sourceLink);

  const snapshot = materializeWindowsToolchain([app]);
  const manifest = path.join(snapshot.packages.get(app.source), 'package.json');
  fs.rmSync(manifest);
  fs.linkSync(path.join(app.source, 'package.json'), manifest);
  assert.throws(() => materializeWindowsToolchain([app]), /invalid windows toolchain cache entry/i);
});

test(
  'The mirrored compiler resolves JSX types from the real workspace toolchain',
  {
    skip: process.platform === 'win32' ? 'Covered by the native Windows app build' : false,
    timeout: 120_000,
  },
  async (t) => {
    const root = fixture(t);
    const original = loadToolchain();
    const graph = collectInstalledPackages(
      original.root,
      (file) => JSON.parse(fs.readFileSync(file, 'utf8')),
      findPackageDir,
      ['npm'],
    );
    const mirror = mappedToolchain(original, materializeWindowsToolchain(graph));
    const staged = await prepareStaging(
      path.join(original.root, 'template'),
      path.join(root, 'app'),
    );
    assert.equal(staged.ok, true, JSON.stringify(staged));
    const project = staged.app.dir;

    for (const [name, target] of Object.entries(mirror.typePackages)) {
      const link = path.join(project, 'node_modules', ...name.split('/'));
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(target, link, 'junction');
    }
    const shim = PLUGIN_TYPECHECK.envDeclarations;
    fs.writeFileSync(path.join(project, shim.file), shim.text);
    const runtime = fs
      .readdirSync(mirror.runtimeDir)
      .filter((name) => name.endsWith('.mjs'))
      .map((name) => path.join(mirror.runtimeDir, name));
    const tsconfig = path.join(project, 'tsconfig.json');
    fs.writeFileSync(
      tsconfig,
      JSON.stringify({
        compilerOptions: PLUGIN_TYPECHECK.compilerOptions,
        include: ['web/src', 'server', 'shared', shim.file],
        files: runtime,
      }),
    );
    try {
      await exec(mirror.tsc, ['-p', tsconfig, '--pretty', 'false'], {
        cwd: project,
        timeout: 60_000,
      });
    } catch (error) {
      assert.fail(error.stdout || error.stderr || error.message);
    }
  },
);
