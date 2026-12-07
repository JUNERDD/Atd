import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  access,
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  FILE_MODE,
  readArchive,
  writeArchive,
} from '../../../scripts/packaging/addons/archive.mjs';
import {
  ADDON_IDS,
  archiveName,
  LOCK_FILE,
  releaseUrls,
  WPS_SELECTION,
} from '../../../scripts/packaging/addons/layout.mjs';
import {
  componentKey,
  componentReceipt,
  restoreServiceComponent,
  verifyServiceComponent,
  writeServiceComponent,
} from '../packaging/release/service-component.mjs';
import { stageWindowsReleaseAddons } from '../scripts/prepare-service-pack.mjs';
import { nodePath, ripgrepPath, servicePath } from '../scripts/verify-app/paths.mjs';
import { releaseUrlsFor } from '../../../scripts/packaging/addons/pack.mjs';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const version = '0.13.0-rc.2';
const cli = 'layout/' + servicePath + '/dist/cli.js';
const stagedNode = 'layout/' + nodePath;

function inputsFor(arch, node, ripgrep) {
  return {
    schemaVersion: 1,
    kind: 'windows-service',
    platform: 'win32',
    arch,
    version,
    gitTree: '1'.repeat(40),
    packageLock: '2'.repeat(64),
    cargoLock: '3'.repeat(64),
    node: { version: 'v24.22.3', sha256: digest(node) },
    rust: { compiler: 'fixture rustc for ' + arch },
    toolchain: { pnpm: '12.21.0', ripgrep: digest(ripgrep), sdkVersion: 'fixture' },
  };
}

async function priorBuild(root, arch) {
  const source = path.join(root, 'source-' + arch);
  const cache = path.join(root, 'component-' + arch);
  const node = 'fixture Node for ' + arch;
  const ripgrep = 'fixture rg for ' + arch;
  const inputs = inputsFor(arch, node, ripgrep);
  const files = new Map([
    [stagedNode, node],
    ['layout/' + ripgrepPath, ripgrep],
    [cli, "console.log('real staged entry');"],
  ]);
  let manifestHash;
  const addons = ADDON_IDS.map((id) => {
    const name = id === WPS_SELECTION ? 'main.js' : 'worker.mjs';
    const data = Buffer.from('console.log("fixture");');
    const manifest = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        id,
        platform: 'win32',
        arch,
        version: '1.2.3',
        entries: { script: name },
        executables: [],
        files: [{ path: name, size: data.length, sha256: digest(data) }],
      }),
    );
    const archive = writeArchive([
      { path: 'addon.json', mode: FILE_MODE, data: manifest },
      { path: name, mode: FILE_MODE, data },
    ]);
    const asset = {
      id,
      platform: 'win32',
      arch,
      version: '1.2.3',
      size: archive.length,
      unpackedSize: manifest.length + data.length,
      sha256: digest(archive),
    };
    asset.urls = releaseUrls(asset, version);
    if (id === 'computer-browser') manifestHash = digest(manifest);
    files.set('addons/' + archiveName(asset), archive);
    return asset;
  });
  const lock = JSON.stringify({ schemaVersion: 1, addons });
  files.set(`addons/addons-win32-${arch}.lock.json`, lock);
  files.set('layout/' + servicePath + '/addons.lock.json', lock);
  for (const [name, content] of files) {
    const file = path.join(source, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  await writeServiceComponent(source, cache, inputs);
  return {
    cache,
    source,
    inputs,
    pins: {
      ATD_WINDOWS_BROWSER_NODE_SHA256: digest(node),
      ATD_WINDOWS_BROWSER_MANIFEST_SHA256: manifestHash,
    },
  };
}

for (const arch of ['x64', 'arm64']) {
  test(`an exact offline ${arch} component hit can be restored without any dependency build`, async (t) => {
    const root = await mkdtemp(path.join(await realpath(tmpdir()), 'atd-verified-component-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const { source, cache, inputs, pins } = await priorBuild(root, arch);
    await rm(source, { recursive: true });
    const verified = await verifyServiceComponent(cache, inputs);
    const assembled = path.join(root, 'assembly-' + arch);
    await mkdir(assembled);
    assert.deepEqual(
      await restoreServiceComponent(cache, assembled, inputs, verified.digest),
      pins,
    );
    assert.equal((await lstat(path.join(assembled, stagedNode))).nlink, 1);
    assert.equal(
      await readFile(path.join(assembled, cli), 'utf8'),
      await readFile(path.join(cache, cli), 'utf8'),
    );
  });
}

for (const arch of ['x64', 'arm64']) {
  test('the real ' + arch + ' release add-ons can enter the cold component producer', async (t) => {
    const root = await mkdtemp(path.join(await realpath(tmpdir()), 'atd-build-component-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = path.join(root, 'source');
    const cache = path.join(root, 'component');
    const pack = path.join(source, 'layout', servicePath);
    const addonsDir = path.join(source, 'addons');
    await mkdir(path.join(pack, 'dist'), { recursive: true });
    await mkdir(addonsDir);
    const other = arch === 'arm64' ? 'x64' : 'arm64';
    await writeFile(
      path.join(addonsDir, 'addons-win32-' + other + '.lock.json'),
      'prior architecture',
    );
    // Compile the normal service before this suite. The producer consumes its real browser
    // bundle and CLI, with placeholder native tool bytes only for the portable lock boundary.
    await copyFile(
      new URL('../../agent-service/dist/cli.js', import.meta.url),
      path.join(source, cli),
    );
    const node = 'fixture Node for the portable component boundary';
    const ripgrep = 'fixture rg for the portable component boundary';
    await mkdir(path.dirname(path.join(source, stagedNode)), { recursive: true });
    await writeFile(path.join(source, stagedNode), node);
    await writeFile(path.join(source, 'layout', ripgrepPath), ripgrep);
    const staged = await stageWindowsReleaseAddons({
      arch,
      pack,
      addonsDir,
      urls: releaseUrlsFor(version),
    });
    const published = 'addons-win32-' + arch + '.lock.json';
    const bytes = await readFile(path.join(addonsDir, published));
    const spec = JSON.parse(bytes.toString('utf8'));
    assert.deepEqual(
      new Set(await readdir(addonsDir)),
      new Set([published, ...spec.addons.map(archiveName)]),
    );
    assert.equal(staged.lock, path.join(pack, LOCK_FILE));
    assert.deepEqual(await readFile(staged.lock), bytes);

    const inputs = inputsFor(arch, node, ripgrep);
    await writeServiceComponent(source, cache, inputs);
    const verified = await verifyServiceComponent(cache, inputs);
    assert.deepEqual(verified.pins, {
      ATD_WINDOWS_BROWSER_NODE_SHA256: digest(node),
      ATD_WINDOWS_BROWSER_MANIFEST_SHA256: staged.browserManifestSha256,
    });
    const assembled = path.join(root, 'assembled');
    await mkdir(assembled);
    await restoreServiceComponent(cache, assembled, inputs, verified.digest);
    assert.deepEqual(await readFile(path.join(assembled, 'layout', servicePath, LOCK_FILE)), bytes);
    assert.deepEqual(await readFile(path.join(assembled, 'addons', published)), bytes);
  });
}

test('rejects changed inputs, replacement bytes, receipt digest drift and native app members', async (t) => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'atd-reject-component-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { cache, inputs } = await priorBuild(root, 'x64');
  for (const change of [
    { arch: 'arm64' },
    { version: '0.13.0' },
    { gitTree: 'f'.repeat(40) },
    { packageLock: 'f'.repeat(64) },
    { toolchain: { ...inputs.toolchain, sdkVersion: 'other' } },
  ]) {
    const actual = { ...inputs, ...change };
    assert.notEqual(componentKey(inputs), componentKey(actual));
    await assert.rejects(
      verifyServiceComponent(cache, actual),
      /source, architecture or toolchain changed/,
    );
  }
  await assert.rejects(verifyServiceComponent(cache, inputs, '1'.repeat(64)), /producer digest/);
  const app = path.join(cache, 'layout', 'Atd.exe');
  await writeFile(app, 'a signing leaf from a previous build');
  await assert.rejects(
    verifyServiceComponent(cache, inputs),
    /outside the unsigned Windows service component/,
  );
  await rm(app);
  const file = path.join(cache, cli);
  const original = await readFile(file);
  await writeFile(file, Buffer.alloc(original.length, 0x58));
  await assert.rejects(
    verifyServiceComponent(cache, inputs),
    /file list, length or digest changed/,
  );
});

test('an equally long corrupted WPS archive cannot be produced or reused', async (t) => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'atd-reject-wps-component-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source, cache, inputs } = await priorBuild(root, 'arm64');
  const name = 'addons-win32-' + inputs.arch + '.lock.json';
  const lock = JSON.parse(await readFile(path.join(source, 'addons', name), 'utf8'));
  const relative = 'addons/' + archiveName(lock.addons.find((entry) => entry.id === WPS_SELECTION));
  const original = await readFile(path.join(source, relative));
  const corrupt = Buffer.from(original);
  corrupt[corrupt.length - 9] ^= 0x80;
  assert.equal(corrupt.length, original.length);
  await writeFile(path.join(source, relative), corrupt);
  const rejected = path.join(root, 'refused-cache');
  await assert.rejects(writeServiceComponent(source, rejected, inputs), /lock's size and SHA-256/);
  await assert.rejects(access(rejected), { code: 'ENOENT' });

  await writeFile(path.join(cache, relative), corrupt);
  const receiptFile = path.join(cache, componentReceipt);
  const receipt = JSON.parse(await readFile(receiptFile, 'utf8'));
  // Match the corrupt file in the unsigned receipt; the add-on lock remains the authority.
  receipt.files.find((entry) => entry.path === relative).sha256 = digest(corrupt);
  await writeFile(receiptFile, JSON.stringify(receipt));
  await assert.rejects(verifyServiceComponent(cache, inputs), /lock's size and SHA-256/);
});

test('a WPS manifest with the wrong identity is refused even with a matching archive hash', async (t) => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'atd-reject-wps-identity-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source, inputs } = await priorBuild(root, 'x64');
  const lockPath = path.join(source, 'addons', 'addons-win32-x64.lock.json');
  const lock = JSON.parse(await readFile(lockPath, 'utf8'));
  const artifact = lock.addons.find((entry) => entry.id === WPS_SELECTION);
  const file = path.join(source, 'addons', archiveName(artifact));
  const { entries } = readArchive(await readFile(file));
  const manifest = JSON.parse(entries[0].data.toString('utf8'));
  manifest.arch = 'arm64';
  entries[0].data = Buffer.from(JSON.stringify(manifest));
  const archive = writeArchive(entries);
  artifact.sha256 = digest(archive);
  artifact.size = archive.length;
  artifact.unpackedSize = entries.reduce((size, entry) => size + entry.data.length, 0);
  artifact.urls = releaseUrls(artifact, version);
  await writeFile(file, archive);
  for (const name of [lockPath, path.join(source, 'layout', servicePath, LOCK_FILE)])
    await writeFile(name, JSON.stringify(lock));
  const refused = path.join(root, 'refused-cache');
  await assert.rejects(writeServiceComponent(source, refused, inputs), /addon.json arch is arm64/);
  await assert.rejects(access(refused), { code: 'ENOENT' });
});

test('rejects linked payload and receipt files before materialization', async (t) => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'atd-reject-component-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { cache, inputs } = await priorBuild(root, 'arm64');
  const receipt = path.join(cache, componentReceipt);
  const external = path.join(root, 'outside-receipt');
  await link(receipt, external);
  await assert.rejects(verifyServiceComponent(cache, inputs), /ordinary file/);
  await rm(external);
  const node = path.join(cache, stagedNode);
  await link(node, external);
  await assert.rejects(verifyServiceComponent(cache, inputs), /link or alias/);
  await rm(external);
  const empty = path.join(root, 'assembly');
  await mkdir(empty);
  const verified = await verifyServiceComponent(cache, inputs);
  await symlink(root, path.join(empty, 'layout'), 'junction');
  await assert.rejects(
    restoreServiceComponent(cache, empty, inputs, verified.digest),
    /empty physical destination/,
  );
  const junction = path.join(cache, 'layout', 'resources', 'linked');
  await symlink(root, junction, 'junction');
  await assert.rejects(verifyServiceComponent(cache, inputs), /link|junction/);
});
