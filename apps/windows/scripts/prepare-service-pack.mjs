#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import {
  appendFile,
  copyFile,
  cp,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { COMPUTER_BROWSER } from '../../../scripts/packaging/addons/layout.mjs';
import { packAddons, releaseUrlsFor } from '../../../scripts/packaging/addons/pack.mjs';
import { deployService, runPnpm } from '../../../scripts/packaging/service-pack/deploy.mjs';
import { stageNode } from '../../../scripts/packaging/service-pack/node-release.mjs';
import { findOnPath } from '../packaging/release/identity.mjs';
import { pruneWindowsPack } from './service-pack/prune.mjs';
import { hashFile, nodePath, ripgrepPath, servicePath } from './verify-app/paths.mjs';
import { requireArchitecture } from './verify-app/pe.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const defaultLayout = path.join(repoRoot, 'target', 'windows-app', 'release');
const defaultAddons = path.join(repoRoot, 'tmp', 'windows-addons-release');
const targets = { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' };

async function resolveRipgrep(arch) {
  const file = await findOnPath('rg.exe', async (exe) => {
    try {
      await requireArchitecture(exe, arch);
      return true;
    } catch {
      return false;
    }
  });
  if (!file) throw new Error('Supply --rg with the native rg.exe to include in the installer.');
  return file;
}

function requireNativeNode() {
  const arch = process.arch;
  const machine = process.env.PROCESSOR_ARCHITEW6432 ?? process.env.PROCESSOR_ARCHITECTURE;
  const native = { AMD64: 'x64', ARM64: 'arm64' }[machine?.toUpperCase()];
  if (process.platform !== 'win32' || !targets[arch] || native !== arch)
    throw new Error(
      'Preparing the Windows service pack requires native x64 or arm64 Windows Node.',
    );
  if (process.env.CARGO_BUILD_TARGET && process.env.CARGO_BUILD_TARGET !== targets[arch])
    throw new Error(`CARGO_BUILD_TARGET must use the native ${targets[arch]} target.`);
  return arch;
}

// Vite lists esbuild as an optional peer. Source the corresponding locked package and its
// architecture binary from the extension, which actually declares and builds with esbuild.
async function stageEsbuild(pack, arch) {
  const extension = createRequire(new URL('../../chrome-extension/package.json', import.meta.url));
  const esbuild = extension.resolve('esbuild/package.json');
  const binaryPackage = `@esbuild/win32-${arch}`;
  const binary = createRequire(esbuild).resolve(`${binaryPackage}/esbuild.exe`);
  await requireArchitecture(binary, arch);
  for (const [name, source] of [
    ['esbuild', esbuild],
    [binaryPackage, binary],
  ]) {
    await cp(path.dirname(source), path.join(pack, 'node_modules', ...name.split('/')), {
      recursive: true,
      force: false,
    });
  }
}

export async function checkRipgrepInput(ripgrep, layout, addonsDir) {
  const source = await realpath(ripgrep);
  for (const output of [layout, addonsDir]) {
    // Preparation replaces staging directories. A rerun must never remove its own input.
    const actual = await realpath(output).catch((error) => {
      if (error.code === 'ENOENT') return path.resolve(output);
      throw error;
    });
    const relative = path.relative(actual, source);
    if (
      relative === '' ||
      (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
    )
      throw new Error('Supply an rg.exe outside the output layout and add-on directory.');
  }
  return source;
}

/** Materialize the lock names expected by the service and the external component producer. */
export async function stageWindowsReleaseAddons({ arch, pack, addonsDir, urls }) {
  const { lockFile, manifestHashes } = await packAddons({
    arch,
    platform: 'win32',
    outDir: addonsDir,
    urls,
  });
  for (const other of Object.keys(targets)) {
    if (other !== arch)
      await rm(path.join(addonsDir, 'addons-win32-' + other + '.lock.json'), { force: true });
  }
  const published = path.join(addonsDir, 'addons-win32-' + arch + '.lock.json');
  await rename(lockFile, published);
  const lock = path.join(pack, path.basename(lockFile));
  await copyFile(published, lock);
  return { lock, browserManifestSha256: manifestHashes[COMPUTER_BROWSER] };
}

export async function prepareServicePack({
  layout = defaultLayout,
  addonsDir = defaultAddons,
  marketingVersion,
  rg,
} = {}) {
  const arch = requireNativeNode();
  layout = path.resolve(layout);
  addonsDir = path.resolve(addonsDir);
  const windowsVersion = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8'),
  ).version;
  const urls = releaseUrlsFor(marketingVersion ?? windowsVersion);
  const ripgrep = await checkRipgrepInput(rg ?? (await resolveRipgrep(arch)), layout, addonsDir);
  await requireArchitecture(ripgrep, arch);

  // Force the normal dependency graph and service compile before the add-on reads dist.
  runPnpm(['exec', 'turbo', 'run', 'build', '--filter=@atd/agent-service', '--force'], {
    cwd: repoRoot,
  });
  const node = await stageNode({
    repoRoot,
    arch,
    stageDir: path.dirname(path.join(layout, nodePath)),
    platform: 'win32',
  });
  await requireArchitecture(node, arch);
  const rgDestination = path.join(layout, ripgrepPath);
  await copyFile(ripgrep, rgDestination);
  await requireArchitecture(rgDestination, arch);
  const pack = path.join(layout, servicePath);
  await deployService({ repoRoot, packDir: pack, nodeLinker: 'hoisted' });
  await stageEsbuild(pack, arch);
  await pruneWindowsPack(pack, arch);
  const { lock, browserManifestSha256 } = await stageWindowsReleaseAddons({
    arch,
    pack,
    addonsDir,
    urls,
  });
  await writeFile(
    path.join(pack, 'build-info.json'),
    `${JSON.stringify({ version: 1, buildId: randomUUID() }, null, 2)}\n`,
  );
  const browserPins = {
    ATD_WINDOWS_BROWSER_NODE_SHA256: await hashFile(node),
    ATD_WINDOWS_BROWSER_MANIFEST_SHA256: browserManifestSha256,
  };
  console.log(`Staged Windows ${arch} service and build-pinned browser worker at ${layout}.`);
  return { arch, node, pack, lock, addonsDir, browserPins };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({
      options: {
        layout: { type: 'string' },
        'addons-dir': { type: 'string' },
        'marketing-version': { type: 'string' },
        'github-env': { type: 'string' },
        rg: { type: 'string' },
      },
    });
    const { browserPins } = await prepareServicePack({
      layout: values.layout,
      addonsDir: values['addons-dir'],
      marketingVersion: values['marketing-version'],
      rg: values.rg,
    });
    const env = Object.entries(browserPins)
      .map(([name, hash]) => `${name}=${hash}\n`)
      .join('');
    if (values['github-env']) {
      const output = path.resolve(values['github-env']);
      await mkdir(path.dirname(output), { recursive: true });
      await appendFile(output, env);
    } else {
      console.log(env.trimEnd());
    }
  } catch (error) {
    console.error(`prepare-service-pack: ${error.message}`);
    process.exitCode = 1;
  }
}
