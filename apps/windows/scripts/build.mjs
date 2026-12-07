import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FILE_MODE, writeArchive } from '../../macos/scripts/addons/archive.mjs';
import { browserPayload } from '../../macos/scripts/addons/browser.mjs';
import {
  BROWSER_WORKER,
  COMPUTER_BROWSER,
  LOCK_FILE,
  MANIFEST_FILE,
} from '../../macos/scripts/addons/layout.mjs';
import { checkLock, checkManifest } from '../../macos/scripts/addons/schema.mjs';
import { stageSparseAssets } from '../packaging/sparse-msix/manifest.mjs';

export const root = fileURLToPath(new URL('../../../', import.meta.url));

const programs = [
  ['ai-win-shell', 'atd-shell.exe', 'Atd.exe'],
  ['ai-win-driver', 'atd-computer-driver.exe'],
  ['ai-win-chrome-host', 'atd-chrome-host.exe'],
  ['ai-win-launcher', 'atd-cli-launcher.exe', 'bin/atd.exe'],
  ['ai-win-sandbox-helper', 'atd-sandbox-helper.exe'],
  ['ai-win-explorer-ext', 'atd_explorer_ext.dll'],
].map(([crate, binary, destination = binary]) => ({ crate, binary, destination }));

export function debugReceiptKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]);
  return { privateKey, publicKey, pin: point.toString('hex') };
}

const DEV_PROGRAM_FILES = ['atd-dev-programs.json', 'atd-dev-programs.sig'];
const NODE_FILE = 'resources/node/node.exe';
const WORKER_PAYLOAD = 'computer-browser/addon.json';
const WORKER_ARCHIVE = 'computer-browser/archive';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const byPath = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

export async function stagePrograms(
  binaries,
  layout,
  { release, debugProgramsKey, browser, signProgram },
) {
  for (const file of DEV_PROGRAM_FILES) await rm(path.join(layout, file), { force: true });
  const hashes = {};
  await mkdir(path.join(layout, 'bin'), { recursive: true });
  for (const { binary, destination } of programs) {
    const staged = path.join(layout, destination);
    await copyFile(path.join(binaries, binary), staged);
    await signProgram?.(staged, destination);
    if (
      !release &&
      ['Atd.exe', 'atd-computer-driver.exe', 'atd-chrome-host.exe'].includes(destination)
    )
      hashes[destination] = hash(await readFile(staged));
  }
  if (release) return;
  if (browser) {
    const node = path.join(layout, NODE_FILE);
    await mkdir(path.dirname(node), { recursive: true });
    await copyFile(browser.node, node);
    const arch = await imageArch(path.join(layout, 'Atd.exe'));
    if (arch !== browser.arch || (await imageArch(node)) !== arch)
      throw new Error(
        'The staged Node executable and browser add-on must match the Atd architecture.',
      );
    hashes[NODE_FILE] = hash(await readFile(node));
    hashes[WORKER_PAYLOAD] = browser.manifest;
    hashes[WORKER_ARCHIVE] = browser.archive;
  }
  const receipt = Buffer.from(JSON.stringify(hashes));
  const signature = sign('sha256', receipt, { key: debugProgramsKey, dsaEncoding: 'ieee-p1363' });
  await writeFile(path.join(layout, DEV_PROGRAM_FILES[1]), signature);
  await writeFile(path.join(layout, DEV_PROGRAM_FILES[0]), receipt);
}

async function imageArch(file) {
  const executable = await open(file);
  try {
    const dos = Buffer.alloc(64);
    const pe = Buffer.alloc(6);
    if (
      (await executable.read(dos, 0, dos.length, 0)).bytesRead !== dos.length ||
      dos.readUInt16LE(0) !== 0x5a4d ||
      (await executable.read(pe, 0, pe.length, dos.readUInt32LE(60))).bytesRead !== pe.length ||
      pe.readUInt32LE(0) !== 0x4550
    )
      throw new Error('The Windows build output is not a valid PE image.');
    const machine = pe.readUInt16LE(4);
    if (machine === 0x8664) return 'x64';
    if (machine === 0xaa64) return 'arm64';
    throw new Error('The Windows build output has an unsupported architecture.');
  } finally {
    await executable.close();
  }
}

async function publishFile(destination, bytes) {
  const staging = await mkdtemp(path.join(path.dirname(destination), '.atd-stage-'));
  try {
    const temporary = path.join(staging, 'file');
    await writeFile(temporary, bytes);
    await rename(temporary, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

// SQLite's local writer lock releases automatically if a build process exits.
async function withBuildLock(file, action, { signal, timeout = 10_000 } = {}) {
  signal?.throwIfAborted();
  const database = new DatabaseSync(file);
  const deadline = performance.now() + timeout;
  try {
    for (;;) {
      signal?.throwIfAborted();
      try {
        database.exec('BEGIN IMMEDIATE');
        break;
      } catch (error) {
        if (error.errcode !== 5) throw error; // SQLITE_BUSY
        const remaining = deadline - performance.now();
        if (remaining <= 0)
          throw new Error(`Timed out waiting for the Windows build lock: ${file}`, {
            cause: error,
          });
        await delay(Math.min(remaining, 30), undefined, { signal });
      }
    }
    return await action();
  } finally {
    database.close();
  }
}

function windowsArtifact({ payload, arch }) {
  const source = payload.files
    .map(({ path, data, executable }) => {
      if (executable || path.split('/').some((part) => part.endsWith('.')))
        throw new Error('The development browser add-on must contain only regular payload files.');
      return [path, data];
    })
    .sort(byPath);
  if (new Set(source.map(([file]) => file.toLowerCase())).size !== source.length)
    throw new Error('Case-insensitive duplicate in the development browser add-on.');
  if (
    payload.id !== COMPUTER_BROWSER ||
    Object.keys(payload.entries).length !== 1 ||
    payload.entries.worker !== BROWSER_WORKER ||
    !source.some(([file]) => file === 'node_modules/playwright-core/package.json')
  )
    throw new Error('The development browser add-on has the wrong worker layout.');
  const manifest = {
    schemaVersion: 1,
    id: payload.id,
    version: payload.version,
    arch,
    entries: payload.entries,
    executables: [],
    files: source.map(([file, bytes]) => ({ path: file, size: bytes.length, sha256: hash(bytes) })),
  };
  checkManifest(manifest);
  const bytes = Buffer.from(`${JSON.stringify({ ...manifest, platform: 'win32' }, null, 2)}\n`);
  const entries = [[MANIFEST_FILE, bytes], ...source].map(([path, data]) => ({
    path,
    data,
    mode: FILE_MODE,
  }));
  return { manifest: hash(bytes), entries, id: payload.id, version: payload.version };
}

function checkPlatforms(lock) {
  const { addons } = lock;
  if (
    addons.length > 32 ||
    addons.some(({ platform }) => ![undefined, 'darwin', 'win32'].includes(platform))
  )
    throw new Error('Unexpected entries in the development add-on lock.');
  for (const platform of ['darwin', 'win32'])
    checkLock({
      ...lock,
      addons: addons
        .filter((artifact) => (artifact.platform ?? 'darwin') === platform)
        .map(({ platform: _, ...artifact }) => artifact),
    });
}

/** Build an archive from the fixed development worker build and merge it into the watched lock. */
export async function prepareDebugBrowser({ directory, arch, node, payload }) {
  const { manifest, entries, id, version } = windowsArtifact({ payload, arch });
  const bytes = writeArchive(entries);
  const archive = hash(bytes);
  const filename = path.join(directory, `atd-windows-browser-${archive}.tar.gz`);
  const artifact = {
    id,
    version,
    platform: 'win32',
    arch,
    sha256: archive,
    size: bytes.length,
    unpackedSize: entries.reduce((size, entry) => size + entry.data.length, 0),
    urls: [pathToFileURL(filename).href],
  };
  const lockPath = path.join(directory, LOCK_FILE);
  await mkdir(directory, { recursive: true });
  await publishFile(filename, bytes);
  if (hash(await readFile(filename)) !== archive)
    throw new Error('The development add-on archive changed before publication.');
  return {
    arch,
    node,
    manifest,
    archive,
    async activate(signal) {
      await withBuildLock(
        path.join(directory, '.atd-addons.sqlite'),
        async () => {
          const previous = await readFile(lockPath, 'utf8').catch((error) => {
            if (error.code !== 'ENOENT') throw error;
            return '{"schemaVersion":1,"addons":[]}';
          });
          const lock = JSON.parse(previous);
          checkPlatforms(lock);
          const existing = lock.addons.findIndex(
            (entry) => entry.platform === 'win32' && entry.id === id && entry.arch === arch,
          );
          if (existing === -1) lock.addons.push(artifact);
          else lock.addons[existing] = artifact;
          checkPlatforms(lock);
          const updated = `${JSON.stringify(lock, null, 2)}\n`;
          signal?.throwIfAborted();
          if (updated !== previous) await publishFile(lockPath, Buffer.from(updated));
        },
        { signal },
      );
    },
  };
}

const EXTENSION_LIMITS = { files: 8192, bytes: 256 * 1024 * 1024, path: 512 };

function invalidExtension() {
  return new Error('The Windows extension bundle layout is invalid.');
}

function checkExtensionMetadata(relative, bytes) {
  if (relative !== 'manifest.json' && relative !== 'build.json') return;
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    throw invalidExtension();
  }
  if (relative === 'manifest.json') {
    if (value?.manifest_version !== 3) throw invalidExtension();
  } else if (
    typeof value?.build !== 'string' ||
    Buffer.byteLength(value.build, 'utf8') < 1 ||
    Buffer.byteLength(value.build, 'utf8') > 64
  ) {
    throw invalidExtension();
  }
}

async function extensionTree(folder, tree, relative = '') {
  const file = path.join(folder, relative);
  const metadata = await lstat(file);
  if (metadata.isFile()) {
    const limit =
      relative === 'manifest.json' ? 1024 * 1024 : relative === 'build.json' ? 1024 : Infinity;
    tree.bytes += metadata.size;
    if (
      !relative ||
      tree.files.length >= EXTENSION_LIMITS.files ||
      tree.bytes > EXTENSION_LIMITS.bytes ||
      metadata.size > limit
    )
      throw invalidExtension();
    const bytes = await readFile(file);
    if (bytes.length !== metadata.size) throw invalidExtension();
    checkExtensionMetadata(relative, bytes);
    tree.files.push([relative, hash(bytes)]);
    return;
  }
  if (!metadata.isDirectory())
    throw new Error('The Windows extension bundle contains a link or special file.');
  for (const entry of await readdir(file)) {
    const child = relative ? `${relative}/${entry}` : entry;
    if (
      !/^[a-zA-Z0-9_.-]+$/.test(entry) ||
      entry.endsWith('.') ||
      child.length > EXTENSION_LIMITS.path
    )
      throw new Error('The Windows extension bundle contains an unsupported path.');
    await extensionTree(folder, tree, child);
  }
}

async function extensionDigest(folder) {
  const tree = { bytes: 0, files: [] };
  await extensionTree(folder, tree);
  const files = tree.files.sort(byPath);
  if (
    new Set(files.map(([file]) => file.toLowerCase())).size !== files.length ||
    !['manifest.json', 'build.json'].every((required) => files.some(([file]) => file === required))
  )
    throw invalidExtension();
  return hash(files.map(([file, sha256]) => `${file}\0${sha256}\n`).join(''));
}

async function moveIfPresent(source, destination) {
  try {
    await rename(source, destination);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}

async function recoverChromeExtension(extension, previous, pending, remove) {
  const backup = await lstat(previous).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (backup) {
    const expected = await readFile(pending, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    const installed = await extensionDigest(extension).catch(() => undefined);
    if (installed && installed === expected) {
      await remove(previous);
    } else {
      await extensionDigest(previous);
      await remove(extension);
      await rename(previous, extension);
    }
  }
  await remove(pending);
}

export async function stageChromeExtension(source, layout, signal) {
  const resources = path.join(layout, 'resources');
  await mkdir(resources, { recursive: true });
  const resolved = await realpath(layout);
  const lock = path.join(
    path.dirname(resolved),
    `.${path.basename(resolved)}.atd-extension.sqlite`,
  );
  const extension = path.join(resources, 'chrome-extension');
  const staged = path.join(resources, '.chrome-extension-staging');
  const previous = path.join(resources, '.chrome-extension-previous');
  const pending = path.join(resources, '.chrome-extension-promotion.sha256');
  const remove = (folder) => rm(folder, { recursive: true, force: true });
  return withBuildLock(
    lock,
    async () => {
      // A surviving backup is needed until the promoted tree matches the recorded digest.
      await recoverChromeExtension(extension, previous, pending, remove);
      await remove(staged);
      try {
        await cp(source, staged, { recursive: true, force: false, errorOnExist: true });
        const stamp = await extensionDigest(staged);
        signal?.throwIfAborted();
        await writeFile(pending, stamp, { flag: 'wx' });
        const backedUp = await moveIfPresent(extension, previous);
        try {
          signal?.throwIfAborted();
          await rename(staged, extension);
        } catch (error) {
          if (backedUp) await rename(previous, extension);
          await remove(pending);
          throw error;
        }
        if (backedUp) await remove(previous);
        await remove(pending);
        return stamp;
      } finally {
        await remove(staged);
      }
    },
    { signal },
  );
}

export function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: 'inherit',
      windowsHide: true,
      ...options,
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with ${signal ?? code}`));
    });
  });
}

async function vite(directory, flags, signal) {
  const require = createRequire(path.join(directory, 'package.json'));
  const cli = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
  await run(process.execPath, [cli, 'build', ...flags], { cwd: directory, signal });
}

export async function compileDebugBrowserWorker(service, signal) {
  const require = createRequire(path.join(service, 'package.json'));
  const compiler = path.join(
    path.dirname(require.resolve('typescript/package.json')),
    'bin',
    'tsc',
  );
  await run(process.execPath, [compiler, '-p', 'tsconfig.json'], { cwd: service, signal });
}

export async function build({
  release = false,
  output,
  signal,
  developmentSigning,
  widgetsBoard = false,
  pickerImage,
} = {}) {
  if (process.platform !== 'win32') {
    if (release || output) throw new Error('Staging Windows executables requires Windows.');
    const args = ['build', '--locked', '--package', 'ai-win-*'];
    if (widgetsBoard) args.push('--features', 'ai-win-shell/win11-widgets-board');
    await run('cargo', args, { signal });
    return;
  }
  if (widgetsBoard && !pickerImage)
    throw new Error('Use --picker-preview with the canonical Widgets Board picker PNG.');
  await run(process.execPath, ['apps/desktop/scripts/export-bridge-schema.mjs', '--check'], {
    signal,
  });
  await run(process.execPath, ['apps/windows/scripts/generate-bridge-types.mjs', '--check'], {
    signal,
  });
  const target = path.resolve(root, process.env.CARGO_TARGET_DIR || 'target');
  const profile = release ? 'release' : 'debug';
  const layout = output ?? path.join(target, 'windows-app', profile);
  const args = ['build', '--locked', ...programs.flatMap(({ crate }) => ['--package', crate])];
  if (release) args.push('--release');
  if (widgetsBoard) args.push('--features', 'ai-win-shell/win11-widgets-board');
  const key = release ? undefined : debugReceiptKey();
  const env = { ...process.env };
  if (key) env.ATD_WINDOWS_DEV_PROGRAMS_P256 = key.pin;
  if (developmentSigning) {
    if (release) throw new Error('Development signing is only available for Debug.');
    env.ATD_WINDOWS_DEV_SIGNER_SHA256 = developmentSigning.pin;
  }

  if (release) {
    const extension = path.join(root, 'apps', 'chrome-extension');
    await vite(extension, ['--mode', 'release'], signal);
    env.ATD_WINDOWS_CHROME_TREE_SHA256 = await stageChromeExtension(
      path.join(extension, 'dist', 'release'),
      layout,
      signal,
    );
    const desktop = path.join(root, 'apps', 'desktop');
    await vite(desktop, [], signal);
    const renderer = path.join(layout, 'resources', 'renderer');
    await rm(renderer, { recursive: true, force: true });
    await cp(path.join(desktop, 'dist-native'), renderer, { recursive: true });
  }
  await run('cargo', args, { signal, env });
  const binaries = path.join(target, process.env.CARGO_BUILD_TARGET || '', profile);
  let browser;
  if (!release) {
    try {
      const arch = await imageArch(path.join(binaries, 'atd-shell.exe'));
      if ((await imageArch(process.execPath)) !== arch)
        throw new Error('Run the Windows build with Node of the same architecture as Atd.');
      const service = path.join(root, 'apps', 'agent-service');
      const directory = path.join(root, 'tmp', 'addons');
      await mkdir(directory, { recursive: true });
      const payload = await withBuildLock(
        path.join(directory, '.atd-browser-compile.sqlite'),
        async () => {
          await compileDebugBrowserWorker(service, signal);
          return browserPayload({ repoRoot: root });
        },
        { signal, timeout: 60_000 },
      );
      browser = await prepareDebugBrowser({ directory, arch, node: process.execPath, payload });
    } catch (error) {
      if (signal?.aborted) throw error;
      console.warn(`The optional debug browser worker is unavailable: ${error.message}`);
    }
  }
  const stage = (browser) =>
    stagePrograms(binaries, layout, {
      release,
      debugProgramsKey: key?.privateKey,
      browser,
      signProgram: developmentSigning?.sign,
    });
  try {
    await stage(browser);
  } catch (error) {
    if (!browser || signal?.aborted) throw error;
    console.warn(`The optional debug browser worker could not be staged: ${error.message}`);
    browser = undefined;
    await stage();
  }
  await browser?.activate(signal).catch((error) => {
    if (signal?.aborted) throw error;
    console.warn(`The optional debug browser worker lock could not be updated: ${error.message}`);
  });
  await stageSparseAssets({
    layout,
    widgets: widgetsBoard,
    pickerImage,
    icon: path.join(
      root,
      'packages/ui/src/assets/brands/atd',
      release ? 'app-icon.png' : 'app-icon-dev.png',
    ),
  });
  return layout;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      release: { type: 'boolean' },
      'widgets-board': { type: 'boolean' },
      'picker-preview': { type: 'string' },
    },
  });
  await build({
    release: values.release,
    widgetsBoard: values['widgets-board'],
    pickerImage: values['picker-preview'],
  });
}
