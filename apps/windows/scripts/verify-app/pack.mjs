import { access, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  ADDON_ONLY_LINKS,
  COMPUTER_WORKER_DIR,
  PACK_ADDONS_LOCK,
  PI_TUI,
} from '../../../../scripts/packaging/verify-app/pack-layout.mjs';
import { checkAppToolchain } from '../../../../scripts/packaging/verify-app/toolchain-check.mjs';
import { checkBuildLock } from '../../../../scripts/packaging/addons/schema.mjs';
import { fileIndexBinary, packageRoots, piTuiBinary } from '../service-pack/prune.mjs';
import { native } from './native.mjs';
import {
  filesIn,
  nodePath,
  physicalLayout,
  ripgrepPath,
  sandboxPath,
  servicePath,
} from './paths.mjs';
import { requireArchitecture } from './pe.mjs';

const requiredPackages = {
  '@napi-rs/keyring': () => 'package.json',
  '@napi-rs/keyring-win32-ARCH-msvc': (arch) => `keyring.win32-${arch}-msvc.node`,
  '@esbuild/win32-ARCH': () => 'esbuild.exe',
  '@rolldown/binding-win32-ARCH-msvc': (arch) => `rolldown-binding.win32-${arch}-msvc.node`,
  'lightningcss-win32-ARCH-msvc': (arch) => `lightningcss.win32-${arch}-msvc.node`,
  '@tailwindcss/oxide-win32-ARCH-msvc': (arch) => `tailwindcss-oxide.win32-${arch}-msvc.node`,
  '@typescript/typescript-win32-ARCH': () => path.join('lib', 'tsc.exe'),
  '@silvia-odwyer/photon-node': () => 'photon_rs_bg.wasm',
  '@atd/file-index': fileIndexBinary,
  [PI_TUI]: piTuiBinary,
};

async function checkModules(nodes, arch) {
  const addons = [];
  const esbuild = [];
  for (const [template, member] of Object.entries(requiredPackages)) {
    const name = template.replace('ARCH', arch);
    const roots = nodes.filter((pkg) => pkg.name === name);
    if (roots.length === 0) throw new Error(`The pack is missing ${name}.`);
    for (const { dir } of roots) {
      const file = path.join(dir, member(arch));
      await access(file);
      if (name === PI_TUI) addons.push(file);
      if (name.startsWith('@esbuild/')) {
        const { version } = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
        esbuild.push({ file, version });
      }
    }
  }
  return { addons, esbuild };
}

function checkLoads(node, pack, addons, env) {
  const script = `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    import { pathToFileURL } from 'node:url';
    const require = createRequire(${JSON.stringify(path.join(pack, 'package.json'))});
    const index = await import(pathToFileURL(require.resolve('@atd/file-index')).href);
    assert.equal(typeof index.FileIndex, 'function');
    assert.equal(typeof require('@napi-rs/keyring').Entry, 'function');
    for (const addon of ${JSON.stringify(addons)}) {
      const clipboard = require(addon);
      assert.equal(typeof clipboard.getText, 'function');
      assert.equal(typeof clipboard.getImage, 'function');
    }
    const photon = require('@silvia-odwyer/photon-node');
    const image = new photon.PhotonImage(new Uint8Array([255, 0, 0, 255]), 1, 1);
    try {
      const [red, green, blue, alpha] = image.get_raw_pixels();
      assert.deepEqual([red, green, blue, alpha], [255, 0, 0, 255]);
      photon.grayscale(image);
      const gray = image.get_raw_pixels();
      assert.equal(gray[0], gray[1]);
      assert.equal(gray[1], gray[2]);
      assert.notEqual(gray[0], 255);
      assert.equal(gray[3], 255);
    } finally { image.free(); }
  `;
  native(node, ['--input-type=module', '--eval', script], env, { cwd: pack });
}

export async function verifyPack({ layout, arch, env }) {
  layout = await physicalLayout(layout);
  const pack = path.join(layout, servicePath);
  // Walk the entire image before loading a module or spawning any of its programs. This also
  // covers the Node, rg and helper outside the service subtree and their ancestor directories.
  const packFiles = await filesIn(
    layout,
    (name, file) => file.startsWith(pack + path.sep) && /\.(exe|dll|node)$/i.test(name),
  );
  const node = path.join(layout, nodePath);
  const rg = path.join(layout, ripgrepPath);
  for (const part of [
    'dist/cli.js',
    'dist/plugin-cli.js',
    'external-skills/atd-plugin/SKILL.md',
    'product-skills/create-plugin/references/manifest.md',
    'node_modules/@earendil-works/pi-coding-agent/dist/index.js',
    'node_modules/@atd/app-kit/dist/node/index.js',
  ])
    await access(path.join(pack, part));

  const manifest = JSON.parse(await readFile(path.join(pack, 'package.json'), 'utf8'));
  if (ADDON_ONLY_LINKS.some((name) => Object.hasOwn(manifest.dependencies, name)))
    throw new Error('The pack still declares direct dependencies for the browser add-on.');
  const packages = await packageRoots(path.join(pack, 'node_modules'));
  if (
    (await stat(path.join(pack, COMPUTER_WORKER_DIR), { throwIfNoEntry: false })) ||
    packages.some(({ name }) => name === ADDON_ONLY_LINKS[0])
  )
    throw new Error('The browser worker or its exclusive runtime still ships in the service.');
  const lock = path.join(pack, PACK_ADDONS_LOCK);
  checkBuildLock(JSON.parse(await readFile(lock, 'utf8')), arch, lock, 'win32');

  for (const image of [...packFiles, node, rg, path.join(layout, sandboxPath)])
    await requireArchitecture(image, arch);
  const version = (
    await readFile(new URL('../../../../.node-version', import.meta.url), 'utf8')
  ).trim();
  const probe = native(
    node,
    ['-p', 'JSON.stringify([process.platform,process.arch,process.version])'],
    env,
  );
  if (probe.stdout.trim() !== JSON.stringify(['win32', arch, `v${version}`]))
    throw new Error(
      `Unexpected bundled Node platform, architecture or version: ${probe.stdout.trim()}`,
    );
  const grep = native(rg, ['--version'], env);
  if (!/^ripgrep \d+\.\d+\.\d+\b/.test(grep.stdout))
    throw new Error(`The bundled rg did not report its version: ${grep.stdout.trim()}`);

  const { addons, esbuild } = await checkModules(packages, arch);
  checkLoads(node, pack, addons, env);
  for (const { file, version } of esbuild) {
    const result = native(file, ['--version'], env);
    if (result.stdout.trim() !== version)
      throw new Error(`${file} reported ${result.stdout.trim()}, expected ${version}.`);
  }
  checkAppToolchain(node, pack, env);
  console.log(
    `Verified ${packFiles.length + 3} ${arch} PE images, keyring, file index, Pi TUI, Photon, esbuild, rg and the offline sandbox toolchain.`,
  );
}
