import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { compileDebugBrowserWorker, stageChromeExtension } from '../scripts/build.mjs';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const buildScript = new URL('../scripts/build.mjs', import.meta.url).href;

function childFixture(t, script, args) {
  const child = spawn(
    process.execPath,
    ['--input-type=module', '--eval', script, buildScript, ...args],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
  );
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr += chunk;
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    await closed;
  });
  return {
    child,
    async message(expected) {
      const [value] = await once(child, 'message', { signal: AbortSignal.timeout(8_000) });
      assert.equal(value, expected);
    },
    async exits(code, signal = null) {
      assert.deepEqual(await closed, [code, signal], stderr);
      return stderr;
    },
  };
}

const activationFixture = `
  import { once } from 'node:events';
  import fs from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';
  import path from 'node:path';
  import { DatabaseSync } from 'node:sqlite';
  const [module, directory, arch, version, mode] = process.argv.slice(1);
  if (mode === 'hold') {
    const read = fs.promises.readFile;
    fs.promises.readFile = async (file, ...args) => {
      const value = await read(file, ...args);
      if (path.basename(file) === 'addons.lock.json') {
        const release = once(process, 'message');
        process.send('read');
        await release;
      }
      return value;
    };
    syncBuiltinESMExports();
  }
  if (mode === 'report contention') {
    const exec = DatabaseSync.prototype.exec;
    let reported = false;
    DatabaseSync.prototype.exec = function (sql) {
      try {
        return exec.call(this, sql);
      } catch (error) {
        if (error.errcode === 5 && !reported) {
          reported = true;
          process.send('busy');
        }
        throw error;
      }
    };
  }
  const { prepareDebugBrowser } = await import(module);
  const browser = await prepareDebugBrowser({
    directory,
    arch,
    node: process.execPath,
    payload: {
      id: 'computer-browser',
      version,
      entries: { worker: 'worker.mjs' },
      files: [
        { path: 'worker.mjs', data: Buffer.from(version) },
        { path: 'node_modules/playwright-core/package.json', data: Buffer.from('{}') },
      ],
    },
  });
  await browser.activate();
  process.disconnect();
`;

test('Debug workers merge two architectures across processes and retry after a holder exits', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'atd-windows-activation-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const lockPath = path.join(directory, 'addons.lock.json');
  const retained = [
    {
      id: 'computer-browser',
      version: 'darwin-fixture',
      arch: 'x64',
      size: 10,
      unpackedSize: 15,
      sha256: 'b'.repeat(64),
      urls: ['https://fixture.invalid/darwin'],
    },
    {
      id: 'wps-selection',
      version: 'retained',
      platform: 'win32',
      arch: 'arm64',
      size: 10,
      unpackedSize: 15,
      sha256: 'c'.repeat(64),
      urls: ['https://fixture.invalid/wps'],
    },
  ];
  await writeFile(lockPath, JSON.stringify({ schemaVersion: 1, addons: retained }));
  const activate = (...args) => childFixture(t, activationFixture, [directory, ...args]);
  const x64 = activate('x64', 'x64-fixture', 'hold');
  await x64.message('read');
  const arm64 = activate('arm64', 'arm64-fixture', 'report contention');
  await arm64.message('busy');
  x64.child.send('release');
  await Promise.all([x64.exits(0), arm64.exits(0)]);

  const original = JSON.parse(await readFile(lockPath, 'utf8'));
  assert.deepEqual(original.addons.slice(0, 2), retained);
  assert.deepEqual(
    original.addons.slice(2).map(({ arch, version, platform }) => ({ arch, version, platform })),
    [
      { arch: 'x64', version: 'x64-fixture', platform: 'win32' },
      { arch: 'arm64', version: 'arm64-fixture', platform: 'win32' },
    ],
  );
  for (const artifact of original.addons.slice(2))
    assert.equal(digest(await readFile(fileURLToPath(artifact.urls[0]))), artifact.sha256);

  const interrupted = activate('x64', 'interrupted', 'hold');
  await interrupted.message('read');
  interrupted.child.kill('SIGKILL');
  await interrupted.exits(null, 'SIGKILL');
  assert.deepEqual(JSON.parse(await readFile(lockPath, 'utf8')), original);

  await activate('x64', 'recovered', 'normal').exits(0);
  const retried = JSON.parse(await readFile(lockPath, 'utf8'));
  assert.deepEqual(retried.addons.slice(0, 2), retained);
  assert.equal(retried.addons.length, 4);
  assert.equal(retried.addons[2].arch, 'x64');
  assert.equal(retried.addons[2].version, 'recovered');
  assert.deepEqual(retried.addons[3], original.addons[3]);
});

const switchFixture = `
  import { once } from 'node:events';
  import fs from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';
  import path from 'node:path';
  const [module, source, layout, mode] = process.argv.slice(1);
  const rename = fs.promises.rename;
  fs.promises.rename = async (from, to) => {
    if (mode === 'reject' && path.basename(from) === '.chrome-extension-staging')
      throw Object.assign(new Error('fixture denied the staged rename'), { code: 'EIO' });
    await rename(from, to);
    const backedUp = mode === 'crash' && path.basename(to) === '.chrome-extension-previous';
    const promoted = mode === 'after promotion' && path.basename(from) === '.chrome-extension-staging';
    if (backedUp || promoted) {
      const resumed = once(process, 'message');
      process.send(backedUp ? 'backed up' : 'promoted');
      await resumed;
    }
  };
  syncBuiltinESMExports();
  const { stageChromeExtension } = await import(module);
  await stageChromeExtension(source, layout);
  process.disconnect();
`;

test('Release validates before replacement and recovers the previous extension on failure or crash', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-extension-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const layout = path.join(root, 'install');
  const resources = path.join(layout, 'resources');
  const extension = path.join(resources, 'chrome-extension');
  const old = path.join(root, 'old');
  const next = path.join(root, 'next');
  const invalid = path.join(root, 'invalid');
  for (const folder of [old, next, invalid]) {
    await mkdir(folder);
    await writeFile(path.join(folder, 'manifest.json'), '{"manifest_version":3}');
  }
  await writeFile(path.join(old, 'build.json'), '{"build":"old"}');
  await writeFile(path.join(old, 'old-only.js'), 'retained');
  await writeFile(path.join(next, 'build.json'), '{"build":"next"}');
  await writeFile(path.join(next, 'next-only.js'), 'published');
  const priorStamp = await stageChromeExtension(old, layout);
  const assertOld = async () => {
    assert.deepEqual(await readdir(resources), ['chrome-extension']);
    assert.equal(await readFile(path.join(extension, 'build.json'), 'utf8'), '{"build":"old"}');
    assert.equal(await readFile(path.join(extension, 'old-only.js'), 'utf8'), 'retained');
    assert.equal(
      await readFile(path.join(extension, 'manifest.json'), 'utf8'),
      '{"manifest_version":3}',
    );
    await assert.rejects(readFile(path.join(extension, 'next-only.js')), { code: 'ENOENT' });
  };
  const checkInvalid = () =>
    assert.rejects(stageChromeExtension(invalid, layout), /extension bundle layout is invalid/);

  await checkInvalid();
  await assertOld();
  await writeFile(path.join(invalid, 'build.json'), '{"build":false}');
  await checkInvalid();
  await assertOld();

  const failure = childFixture(t, switchFixture, [next, layout, 'reject']);
  assert.match(await failure.exits(1), /fixture denied the staged rename/);
  await assertOld();

  const interrupted = childFixture(t, switchFixture, [next, layout, 'crash']);
  await interrupted.message('backed up');
  interrupted.child.kill('SIGKILL');
  await interrupted.exits(null, 'SIGKILL');
  await assert.rejects(readFile(path.join(extension, 'build.json')), { code: 'ENOENT' });
  assert.equal(
    await readFile(path.join(resources, '.chrome-extension-previous', 'old-only.js'), 'utf8'),
    'retained',
  );
  await checkInvalid();
  await assertOld();

  const missing = path.join(root, 'missing');
  const interruptPromotion = async () => {
    const promoted = childFixture(t, switchFixture, [next, layout, 'after promotion']);
    await promoted.message('promoted');
    promoted.child.kill('SIGKILL');
    await promoted.exits(null, 'SIGKILL');
  };
  for (const file of ['manifest.json', 'next-only.js']) {
    await interruptPromotion();
    await writeFile(path.join(extension, file), 'damaged');
    assert.equal(
      await readFile(path.join(resources, '.chrome-extension-previous', 'old-only.js'), 'utf8'),
      'retained',
    );
    await assert.rejects(stageChromeExtension(missing, layout), { code: 'ENOENT' });
    await assertOld();
  }

  await interruptPromotion();
  const promotedStamp = await readFile(
    path.join(resources, '.chrome-extension-promotion.sha256'),
    'utf8',
  );
  assert.notEqual(promotedStamp, priorStamp);
  await assert.rejects(stageChromeExtension(missing, layout), { code: 'ENOENT' });
  assert.deepEqual((await readdir(extension)).sort(), [
    'build.json',
    'manifest.json',
    'next-only.js',
  ]);
  assert.deepEqual(await readdir(resources), ['chrome-extension']);
  assert.equal(await readFile(path.join(extension, 'next-only.js'), 'utf8'), 'published');
});

test('Debug worker TypeScript compilation refreshes an existing incremental entry', async (t) => {
  const service = await mkdtemp(path.join(tmpdir(), 'atd-debug-worker-compile-'));
  t.after(() => rm(service, { recursive: true, force: true }));
  const source = path.join(service, 'src/computer/worker/server.ts');
  const built = path.join(service, 'dist/computer/worker/server.js');
  const buildInfo = path.join(service, 'dist/.tsbuildinfo');
  const require = createRequire(import.meta.url);
  const compiler = path.dirname(require.resolve('typescript/package.json'));
  await mkdir(path.join(service, 'node_modules'));
  await symlink(compiler, path.join(service, 'node_modules/typescript'), 'junction');
  await mkdir(path.dirname(source), { recursive: true });
  await writeFile(path.join(service, 'package.json'), '{"type":"module"}');
  await writeFile(
    path.join(service, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        rootDir: 'src',
        outDir: 'dist',
        incremental: true,
        tsBuildInfoFile: 'dist/.tsbuildinfo',
        types: [],
      },
      include: ['src'],
    }),
  );

  await writeFile(source, 'export const worker = "original source";\n');
  await compileDebugBrowserWorker(service);
  assert.match(await readFile(built, 'utf8'), /original source/);
  const previousBuild = await readFile(buildInfo, 'utf8');

  await writeFile(source, 'export const worker = "current source";\n');
  assert.match(await readFile(built, 'utf8'), /original source/);
  await compileDebugBrowserWorker(service);
  assert.match(await readFile(built, 'utf8'), /current source/);
  assert.notEqual(await readFile(buildInfo, 'utf8'), previousBuild);
});
