import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FILE_MODE, writeArchive } from '../../../scripts/packaging/addons/archive.mjs';
import { browserPayload } from '../../../scripts/packaging/addons/browser.mjs';
import {
  BROWSER_WORKER,
  COMPUTER_BROWSER,
  LOCK_FILE,
  MANIFEST_FILE,
} from '../../../scripts/packaging/addons/layout.mjs';
import { checkLock, checkManifest } from '../../../scripts/packaging/addons/schema.mjs';
import { byPath, hashBytes, root, run, withBuildLock } from './build-helpers.mjs';
import { imageArch } from './verify-app/pe.mjs';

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

function windowsArtifact({ payload, arch }) {
  const source = payload.files
    .map(({ path: filePath, data, executable }) => {
      if (executable || filePath.split('/').some((part) => part.endsWith('.')))
        throw new Error('The development browser add-on must contain only regular payload files.');
      return [filePath, data];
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
    platform: 'win32',
    arch,
    entries: payload.entries,
    executables: [],
    files: source.map(([file, bytes]) => ({
      path: file,
      size: bytes.length,
      sha256: hashBytes(bytes),
    })),
  };
  checkManifest(manifest);
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const entries = [[MANIFEST_FILE, bytes], ...source].map(([filePath, data]) => ({
    path: filePath,
    data,
    mode: FILE_MODE,
  }));
  return { manifest: hashBytes(bytes), entries, id: payload.id, version: payload.version };
}

/** Build an archive from the fixed development worker build and merge it into the watched lock. */
export async function prepareDebugBrowser({ directory, arch, node, payload }) {
  const { manifest, entries, id, version } = windowsArtifact({ payload, arch });
  const bytes = writeArchive(entries);
  const archive = hashBytes(bytes);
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
  if (hashBytes(await readFile(filename)) !== archive)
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
          checkLock(lock);
          const existing = lock.addons.findIndex(
            (entry) => entry.platform === 'win32' && entry.id === id && entry.arch === arch,
          );
          if (existing === -1) lock.addons.push(artifact);
          else lock.addons[existing] = artifact;
          checkLock(lock);
          const updated = `${JSON.stringify(lock, null, 2)}\n`;
          signal?.throwIfAborted();
          if (updated !== previous) await publishFile(lockPath, Buffer.from(updated));
        },
        { signal },
      );
    },
  };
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

export async function buildDebugBrowser(binaries, signal) {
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
  return prepareDebugBrowser({ directory, arch, node: process.execPath, payload });
}
