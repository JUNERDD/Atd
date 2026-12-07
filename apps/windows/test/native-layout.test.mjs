import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, verify } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { readArchive } from '../../macos/scripts/addons/archive.mjs';
import { packageRoot } from '../../macos/scripts/addons/browser.mjs';
import {
  compileDebugBrowserWorker,
  debugReceiptKey,
  prepareDebugBrowser,
  stageChromeExtension,
  stagePrograms,
} from '../scripts/build.mjs';

const programs = [
  ['atd-shell.exe', 'Atd.exe'],
  ['atd-computer-driver.exe', 'atd-computer-driver.exe'],
  ['atd-chrome-host.exe', 'atd-chrome-host.exe'],
  ['atd-cli-launcher.exe', 'bin/atd.exe'],
  ['atd-sandbox-helper.exe', 'atd-sandbox-helper.exe'],
  ['atd_explorer_ext.dll', 'atd_explorer_ext.dll'],
];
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

test('stages the computer driver, Chrome host and broker beside Atd and the external CLI under bin', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-windows-layout-'));
  const binaries = path.join(root, 'binaries');
  const layout = path.join(root, 'installation');
  try {
    await mkdir(binaries);
    for (const [name] of programs) await writeFile(path.join(binaries, name), name);
    const { privateKey, publicKey, pin } = debugReceiptKey();
    assert.match(pin, /^[a-f0-9]{128}$/);
    await stagePrograms(binaries, layout, {
      release: false,
      debugProgramsKey: privateKey,
      async signProgram(staged, destination) {
        if (destination === 'Atd.exe') {
          await writeFile(staged, 'atd-shell.exe signed fixture');
        }
      },
    });
    const receipt = await readFile(path.join(layout, 'atd-dev-programs.json'));
    const signature = await readFile(path.join(layout, 'atd-dev-programs.sig'));
    const key = { key: publicKey, dsaEncoding: 'ieee-p1363' };
    assert.equal(signature.length, 64);
    assert.ok(verify('sha256', receipt, key, signature));
    assert.ok(!verify('sha256', Buffer.concat([receipt, Buffer.from(' ')]), key, signature));
    const hashes = JSON.parse(await readFile(path.join(layout, 'atd-dev-programs.json'), 'utf8'));
    for (const [name, location] of programs) {
      const content = location === 'Atd.exe' ? 'atd-shell.exe signed fixture' : name;
      if (['Atd.exe', 'atd-computer-driver.exe', 'atd-chrome-host.exe'].includes(location)) {
        assert.equal(hashes[location], createHash('sha256').update(content).digest('hex'));
      }
      assert.equal(await readFile(path.join(layout, location), 'utf8'), content);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('stages exactly the release extension assets at the native host mirror source', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-extension-layout-'));
  const source = path.join(root, 'release');
  const layout = path.join(root, 'install');
  try {
    await mkdir(source);
    await writeFile(path.join(source, 'manifest.json'), '{"manifest_version":3}');
    await writeFile(path.join(source, 'build.json'), '{"build":"fixture"}');
    const stamp = await stageChromeExtension(source, layout);
    const build = await readFile(path.join(source, 'build.json'));
    const manifest = await readFile(path.join(source, 'manifest.json'));
    assert.equal(
      stamp,
      digest(`build.json\0${digest(build)}\nmanifest.json\0${digest(manifest)}\n`),
    );
    await writeFile(path.join(source, 'new.js'), 'different build');
    assert.notEqual(await stageChromeExtension(source, layout), stamp);
    for (const file of ['manifest.json', 'build.json']) {
      assert.equal(
        await readFile(path.join(layout, 'resources', 'chrome-extension', file), 'utf8'),
        await readFile(path.join(source, file), 'utf8'),
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function pe(machine) {
  const fixture = Buffer.alloc(70);
  fixture.writeUInt16LE(0x5a4d, 0);
  fixture.writeUInt32LE(64, 60);
  fixture.writeUInt32LE(0x4550, 64);
  fixture.writeUInt16LE(machine, 68);
  return fixture;
}

test('a Debug receipt binds both architecture-specific add-on bytes and the staged Node image', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-windows-dev-addon-'));
  try {
    const directory = path.join(root, 'addons');
    const binaries = path.join(root, 'binaries');
    const layout = path.join(root, 'install');
    const node = path.join(root, 'node.exe');
    await mkdir(directory);
    await mkdir(binaries);
    const retained = {
      id: 'wps-selection',
      version: 'retained',
      arch: 'x64',
      platform: 'win32',
      size: 10,
      unpackedSize: 15,
      sha256: 'b'.repeat(64),
      urls: ['https://fixture.invalid/wps'],
    };
    await writeFile(
      path.join(directory, 'addons.lock.json'),
      JSON.stringify({
        schemaVersion: 1,
        addons: [retained],
      }),
    );
    for (const arch of ['x64', 'arm64']) {
      const bytes = pe(arch === 'arm64' ? 0xaa64 : 0x8664);
      await writeFile(node, bytes);
      for (const [name] of programs)
        await writeFile(path.join(binaries, name), name === 'atd-shell.exe' ? bytes : name);
      const browser = await prepareDebugBrowser({
        directory,
        arch,
        node,
        payload: {
          id: 'computer-browser',
          version: 'fixture-version',
          entries: { worker: 'worker.mjs' },
          files: [
            { path: 'worker.mjs', data: Buffer.from('synthetic worker') },
            { path: 'node_modules/playwright-core/package.json', data: Buffer.from('{}') },
          ],
        },
      });
      const key = debugReceiptKey();
      await stagePrograms(binaries, layout, {
        release: false,
        debugProgramsKey: key.privateKey,
        browser,
      });
      await browser.activate();
      const lock = JSON.parse(await readFile(path.join(directory, 'addons.lock.json'), 'utf8'));
      assert.deepEqual(
        lock.addons.find(({ id }) => id === retained.id),
        retained,
      );
      const artifact = lock.addons.find(
        (addon) => addon.id === 'computer-browser' && addon.arch === arch,
      );
      const archive = await readFile(fileURLToPath(artifact.urls[0]));
      assert.equal(artifact.platform, 'win32');
      assert.equal(artifact.sha256, digest(archive));
      assert.equal(artifact.size, archive.length);
      assert.equal(lock.addons.length, arch === 'x64' ? 2 : 3);
      const { entries } = readArchive(archive);
      const manifest = JSON.parse(entries[0].data.toString('utf8'));
      assert.equal(manifest.platform, 'win32');
      assert.equal(manifest.arch, arch);
      assert.equal(manifest.entries.worker, 'worker.mjs');
      assert.equal(digest(entries[0].data), browser.manifest);
      assert.equal(
        artifact.unpackedSize,
        entries.reduce((size, entry) => size + entry.data.length, 0),
      );

      const receipt = await readFile(path.join(layout, 'atd-dev-programs.json'));
      const signature = await readFile(path.join(layout, 'atd-dev-programs.sig'));
      assert.ok(
        verify('sha256', receipt, { key: key.publicKey, dsaEncoding: 'ieee-p1363' }, signature),
      );
      const hashes = JSON.parse(receipt);
      assert.equal(hashes['computer-browser/archive'], artifact.sha256);
      assert.equal(hashes['computer-browser/addon.json'], digest(entries[0].data));
      assert.equal(hashes['resources/node/node.exe'], digest(bytes));
      assert.deepEqual(await readFile(path.join(layout, 'resources/node/node.exe')), bytes);

      await stagePrograms(binaries, layout, {
        release: true,
        debugProgramsKey: key.privateKey,
        browser,
      });
      for (const residue of ['atd-dev-programs.json', 'atd-dev-programs.sig'])
        await assert.rejects(readFile(path.join(layout, residue)), { code: 'ENOENT' });

      await assert.rejects(
        stagePrograms(binaries, layout, {
          release: false,
          debugProgramsKey: key.privateKey,
          browser: { ...browser, arch: arch === 'arm64' ? 'x64' : 'arm64' },
        }),
        /must match the Atd architecture/,
      );
      await assert.rejects(readFile(path.join(layout, 'atd-dev-programs.json')), {
        code: 'ENOENT',
      });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the browser packer finds nested package licenses from Windows Rolldown module IDs', () => {
  const packagePath = 'C:/repo/node_modules/.pnpm/pin/node_modules/@scope/worker';
  assert.equal(packageRoot(`${packagePath}/dist/index.js`), packagePath);
  assert.equal(packageRoot(`${packagePath}/dist/index.js`.replaceAll('/', '\\')), packagePath);
  assert.equal(packageRoot('C:/repo/apps/agent-service/dist/computer/worker/server.js'), null);
});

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
