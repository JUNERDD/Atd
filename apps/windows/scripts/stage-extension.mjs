import {
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { byPath, hashBytes, withBuildLock } from './build-helpers.mjs';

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
    tree.files.push([relative, hashBytes(bytes)]);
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
  return hashBytes(files.map(([file, sha256]) => `${file}\0${sha256}\n`).join(''));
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
