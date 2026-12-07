import { access, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ADDON_ONLY_LINKS,
  COMPUTER_WORKER_DIR,
  PI_TUI,
} from '../../../../scripts/packaging/verify-app/pack-layout.mjs';
import { trimPackageFiles } from '../../../../scripts/packaging/service-pack/prune-store.mjs';
import { filesIn } from '../verify-app/paths.mjs';

export const piTuiBinary = (arch) =>
  path.join('native', 'win32', 'prebuilds', `win32-${arch}`, 'win32-platform.node');
export const fileIndexBinary = (arch) => `file-index.win32-${arch}-msvc.node`;

const unused = new Set([ADDON_ONLY_LINKS[0], 'fsevents']);
const nativeFamilies =
  /^(?:@esbuild\/|@napi-rs\/keyring-|@rolldown\/binding-|@tailwindcss\/oxide-|@typescript\/typescript-|lightningcss-)((?:android|darwin|freebsd|linux|netbsd|openbsd|win32|sunos|aix|openharmony)-[^/]+)$/;

const children = (directory) =>
  readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });

/** The package roots in a physical, hoisted node_modules, including dedupe conflicts. */
export async function packageRoots(modules) {
  const packages = [];
  async function scan(directory) {
    for (const child of await children(directory)) {
      if (!child.isDirectory() || child.name.startsWith('.')) continue;
      const file = path.join(directory, child.name);
      const scoped = child.name.startsWith('@');
      const names = scoped ? await children(file) : [child];
      for (const entry of names) {
        if (!entry.isDirectory()) continue;
        const dir = scoped ? path.join(file, entry.name) : file;
        const name = scoped ? `${child.name}/${entry.name}` : entry.name;
        packages.push({ name, dir });
        await scan(path.join(dir, 'node_modules'));
      }
    }
  }
  await scan(modules);
  return packages;
}

/** pnpm's hoisted linker makes this tree relocatable in the installer without creating links. */
export async function pruneWindowsPack(pack, arch) {
  const modules = path.join(pack, 'node_modules');
  const maps = await filesIn(modules, (name) => name.endsWith('.map'));
  for (const file of maps) await rm(file);
  const packages = await packageRoots(modules);
  const removed = [];
  for (const { name, dir } of packages.reverse()) {
    const platform = nativeFamilies.exec(name)?.[1];
    if (
      unused.has(name) ||
      (platform && ![`win32-${arch}`, `win32-${arch}-msvc`].includes(platform))
    ) {
      await rm(dir, { recursive: true });
      removed.push(name);
      continue;
    }
    await trimPackageFiles(name, dir, { allowMissing: true });
    if (name === PI_TUI) {
      const binary = piTuiBinary(arch);
      await access(path.join(dir, binary));
      for (const native of await children(path.join(dir, 'native'))) {
        if (native.name !== 'win32')
          await rm(path.join(dir, 'native', native.name), { recursive: true });
      }
      const prebuilds = path.dirname(path.dirname(binary));
      for (const prebuild of await children(path.join(dir, prebuilds))) {
        if (prebuild.name !== `win32-${arch}`)
          await rm(path.join(dir, prebuilds, prebuild.name), { recursive: true });
      }
    }
    if (name === '@atd/file-index') {
      for (const file of await children(dir)) {
        if (/^file-index\..+\.node$/.test(file.name) && file.name !== fileIndexBinary(arch))
          await rm(path.join(dir, file.name));
      }
    }
  }
  await rm(path.join(pack, COMPUTER_WORKER_DIR), { recursive: true });
  // The hoisted tree can still contain SDK/Zod copies required by Pi and other dependencies.
  // Remove the worker's direct edges from the staged manifest without changing workspace files.
  const manifestPath = path.join(pack, 'package.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  for (const name of ADDON_ONLY_LINKS) delete manifest.dependencies[name];
  const replacement = path.join(pack, '.atd-package.json');
  await writeFile(replacement, `${JSON.stringify(manifest, null, 2)}\n`);
  await rename(replacement, manifestPath);
  console.log(
    `Removed ${maps.length} source maps and ${removed.length} unused or non-target packages.`,
  );
}
