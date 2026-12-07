import assert from 'node:assert/strict';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { archiveName, releaseUrls } from '../../../scripts/packaging/addons/layout.mjs';
import {
  checkBuildLock,
  checkLock,
  checkManifest,
} from '../../../scripts/packaging/addons/schema.mjs';
import { fileIndexBinary, piTuiBinary, pruneWindowsPack } from '../scripts/service-pack/prune.mjs';
import { checkRipgrepInput } from '../scripts/prepare-service-pack.mjs';
import { verifyPack } from '../scripts/verify-app/pack.mjs';
import { filesIn } from '../scripts/verify-app/paths.mjs';
import { imageArch, requireArchitecture } from '../scripts/verify-app/pe.mjs';

const ids = ['computer-browser', 'wps-selection'];
const sha256 = 'a'.repeat(64);

async function temporary(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atd-pack-contract-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function write(file, content = '') {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
}

function fixtureLock(platform) {
  const addons = ids.map((id) => {
    const artifact = { id, version: '1.0.0', arch: 'arm64', sha256, size: 2, unpackedSize: 8 };
    if (platform) artifact.platform = platform;
    return { ...artifact, urls: releaseUrls(artifact, '0.13.0') };
  });
  return { schemaVersion: 1, addons };
}

test('historical Darwin locks retain their URLs while Windows and new Darwin filenames differ', () => {
  const legacy = fixtureLock();
  const darwin = fixtureLock('darwin');
  const windows = fixtureLock('win32');
  for (const [lock, platform] of [
    [legacy, 'darwin'],
    [darwin, 'darwin'],
    [windows, 'win32'],
  ]) {
    checkBuildLock(lock, 'arm64', 'fixture lock', platform);
    const first = lock.addons[0];
    assert.ok(first.urls[1].endsWith(`/${archiveName(first)}`));
  }
  assert.equal(archiveName(legacy.addons[0]), 'Atd-addon-computer-browser-1.0.0-arm64.tar.gz');
  assert.equal(
    archiveName(darwin.addons[0]),
    'Atd-addon-computer-browser-1.0.0-darwin-arm64.tar.gz',
  );
  assert.equal(
    archiveName(windows.addons[0]),
    'Atd-addon-computer-browser-1.0.0-win32-arm64.tar.gz',
  );
  assert.throws(() => checkBuildLock(legacy, 'arm64', 'fixture lock', 'win32'), /win32-arm64/);
  checkLock({ schemaVersion: 1, addons: [...legacy.addons, ...windows.addons] });
  assert.throws(
    () => checkLock({ schemaVersion: 1, addons: [...legacy.addons, ...darwin.addons] }),
    /twice/,
  );
});

test('Windows add-on manifests validate platform while historical Darwin remains accepted', () => {
  const manifest = {
    schemaVersion: 1,
    id: 'computer-browser',
    version: '1.0.0',
    arch: 'arm64',
    entries: { worker: 'worker.mjs' },
    executables: [],
    files: [{ path: 'worker.mjs', size: 1, sha256 }],
  };
  checkManifest(manifest);
  checkManifest({ ...manifest, platform: 'win32' });
  assert.throws(() => checkManifest({ ...manifest, platform: 'windows' }), /platform/);
});

test('the pack checks both Windows PE machines and rejects truncated or wrong-arch images', async (t) => {
  const root = await temporary(t);
  for (const [arch, machine] of [
    ['x64', 0x8664],
    ['arm64', 0xaa64],
    ['x86', 0x014c],
  ]) {
    const buffer = Buffer.alloc(88);
    buffer.writeUInt16LE(0x5a4d);
    buffer.writeUInt32LE(64, 60);
    buffer.writeUInt32LE(0x4550, 64);
    buffer.writeUInt16LE(machine, 68);
    const file = await write(path.join(root, `${arch}.exe`), buffer);
    assert.equal(await imageArch(file), arch);
    await requireArchitecture(file, arch);
    await assert.rejects(requireArchitecture(file, 'riscv64'), /expected riscv64/);
  }
  const corrupt = await write(path.join(root, 'corrupt.exe'), Buffer.alloc(12));
  await assert.rejects(imageArch(corrupt), /not a PE image/);
});

test('release packs refuse reparse points instead of following or serializing them', async (t) => {
  const root = await temporary(t);
  const packageDir = path.join(root, 'package');
  await write(path.join(packageDir, 'worker.mjs'));
  await symlink(
    packageDir,
    path.join(root, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(filesIn(root), /file link|junction/);
  await access(path.join(packageDir, 'worker.mjs'));
});

test('Windows pack pruning preserves the offline native modules and keeps shared MCP dependencies', async (t) => {
  const root = await temporary(t);
  const modules = path.join(root, 'node_modules');
  const packageJson = await write(
    path.join(root, 'package.json'),
    JSON.stringify({
      dependencies: {
        'playwright-core': '1',
        '@modelcontextprotocol/sdk': '1',
        zod: '1',
        vite: '1',
      },
    }),
  );
  const pi = path.join(modules, '@earendil-works', 'pi-tui');
  const current = [
    path.join(pi, piTuiBinary('arm64')),
    path.join(modules, '@atd/file-index', fileIndexBinary('arm64')),
    path.join(modules, '@esbuild/win32-arm64/esbuild.exe'),
    path.join(modules, '@napi-rs/keyring-win32-arm64-msvc/keyring.node'),
    path.join(modules, '@rolldown/binding-win32-arm64-msvc/rolldown.node'),
    path.join(modules, 'lightningcss-win32-arm64-msvc/lightningcss.node'),
    path.join(modules, '@tailwindcss/oxide-win32-arm64-msvc/oxide.node'),
    path.join(modules, '@typescript/typescript-win32-arm64/lib/tsc.exe'),
    path.join(modules, '@silvia-odwyer/photon-node/photon_rs_bg.wasm'),
    path.join(modules, '@modelcontextprotocol/sdk/index.js'),
    path.join(modules, 'zod/index.js'),
  ];
  const pruned = [
    path.join(pi, piTuiBinary('x64')),
    path.join(pi, 'native/darwin/prebuilds/darwin-arm64/darwin-platform.node'),
    path.join(modules, '@atd/file-index', fileIndexBinary('x64')),
    path.join(modules, '@esbuild/win32-x64/esbuild.exe'),
    path.join(modules, 'fsevents/fsevents.node'),
    path.join(modules, 'playwright-core/index.js'),
    path.join(modules, 'zod/index.js.map'),
    path.join(root, 'dist/computer/worker/server.js'),
  ];
  for (const file of [...current, ...pruned]) await write(file);
  await pruneWindowsPack(root, 'arm64');
  for (const file of current) await access(file);
  for (const file of pruned) await assert.rejects(access(file), { code: 'ENOENT' });
  assert.deepEqual(JSON.parse(await readFile(packageJson, 'utf8')).dependencies, { vite: '1' });
});

test('standalone pack rejects redirected layout, parent, service and tool directories before any probe', async (t) => {
  const temp = await realpath(await temporary(t));
  const external = path.join(temp, 'external');
  await mkdir(path.join(external, 'image'), { recursive: true });
  const alias = path.join(temp, 'alias');
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  await symlink(external, alias, type);
  const check = (layout) =>
    assert.rejects(verifyPack({ layout, arch: 'x64', env: {} }), /link|junction/);
  await check(alias);
  await check(path.join(alias, 'image'));
  for (const relative of ['resources', 'resources/agent-service', 'resources/node']) {
    const image = path.join(temp, relative.replaceAll('/', '-'));
    const link = path.join(image, relative);
    await mkdir(path.dirname(link), { recursive: true });
    await symlink(external, link, type);
    await check(image);
  }
});

test('a rerun cannot stage Node over its own rg input', async (t) => {
  const dir = await realpath(await temporary(t));
  const layout = path.join(dir, 'layout'),
    addons = path.join(dir, 'addons');
  const input = await write(path.join(layout, 'resources/node/rg.exe'), 'existing input');
  const external = await write(path.join(dir, 'layout-sibling/rg.exe'));
  await assert.rejects(checkRipgrepInput(input, layout, addons), /outside the output layout/);
  assert.equal(await readFile(input, 'utf8'), 'existing input');
  assert.equal(await checkRipgrepInput(external, layout, addons), external);
});
