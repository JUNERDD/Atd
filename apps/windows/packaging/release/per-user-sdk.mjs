import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256, vpkVersion } from './identity.mjs';
import { download, repo, run } from './tools.mjs';

const commit = '92d6a1c91716729d449034df5c50307dcce39493';
const archiveHash = 'ade46dc3fdd45ded7d743ed32a8a0c3e211b05e9cf6b05cd3070e9d33eb1fe32';
const patch = fileURLToPath(new URL('./velopack-per-user.patch', import.meta.url));
const sourceMembers = [
  'Cargo.toml',
  'Cargo.lock',
  'LICENSE',
  'locales',
  'src/bins',
  'src/lib-rust',
  'src/l18n',
  'src/lib-nodejs/velopack_nodeffi',
  'src/lib-cpp',
  'src/lib-python',
  'src/wix-dll',
];

export async function prepareSource(archive, source) {
  if ((await sha256(archive)) !== archiveHash)
    throw new Error('Unexpected Velopack source archive.');
  await mkdir(source);
  await run('tar', [
    '-xf',
    archive,
    '-C',
    source,
    '--strip-components',
    '1',
    ...sourceMembers.map((member) => `velopack-${commit}/${member}`),
  ]);
  // Keep the patch and the upstream workspace independent from the application checkout.
  await run('git', ['init', '--quiet'], { cwd: source });
  await run('git', ['apply', '--check', patch], { cwd: source });
  await run('git', ['apply', patch], { cwd: source });
  await copyFile(
    new URL('./per_user.rs', import.meta.url),
    path.join(source, 'src/bins/src/commands/atd_per_user.rs'),
    constants.COPYFILE_EXCL,
  );
  for (const name of ['Cargo.toml', 'Cargo.lock']) {
    const file = path.join(source, name);
    const input = await readFile(file, 'utf8');
    if (!input.includes('"0.0.0-local"'))
      throw new Error(`Missing upstream workspace version in ${name}.`);
    await writeFile(file, input.replaceAll('"0.0.0-local"', JSON.stringify(vpkVersion)));
  }
}

export async function verifyPerUserSdk(program) {
  const response = await run(program, ['--atd-per-user-policy'], {
    capture: true,
    timeout: 15_000,
  });
  if (response.trim() !== 'atd-velopack-per-user-v1')
    throw new Error('The updater lacks the Atd per-user policy.');
}

export async function buildPerUserSdk(scratch, layout, arch) {
  const target = { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' }[arch];
  if (!target || process.platform !== 'win32' || arch !== process.arch)
    throw new Error('Expected a native Windows SDK build.');
  const temp = await mkdtemp(path.join(scratch, 'velopack-build-'));
  try {
    const archive = path.join(temp, 'source.tar.gz');
    const source = path.join(temp, 'source');
    await download(`https://codeload.github.com/velopack/velopack/tar.gz/${commit}`, archive);
    await prepareSource(archive, source);
    const licenses = path.join(layout, 'resources', 'licenses');
    await mkdir(licenses, { recursive: true });
    await copyFile(
      path.join(source, 'LICENSE'),
      path.join(licenses, 'Velopack.txt'),
      constants.COPYFILE_EXCL,
    );
    const toolchain = (await readFile(path.join(repo, 'rust-toolchain.toml'), 'utf8')).match(
      /^channel\s*=\s*"([.0-9]+)"$/m,
    )?.[1];
    if (!toolchain) throw new Error('Expected an exact project Rust toolchain.');
    const buildDir = path.join(temp, 'target');
    const env = {
      ...process.env,
      CARGO_TARGET_DIR: buildDir,
      RUSTFLAGS: '-C target-feature=+crt-static',
    };
    delete env.CARGO_ENCODED_RUSTFLAGS;
    await run(
      'cargo',
      [
        `+${toolchain}`,
        'build',
        '--locked',
        '--release',
        '--target',
        target,
        '-p',
        'velopack_bins',
        '--features',
        'windows',
        '--bin',
        'setup',
        '--bin',
        'update',
      ],
      { cwd: source, env },
    );
    const bin = path.join(buildDir, target, 'release');
    const updater = path.join(layout, 'Squirrel.exe');
    await copyFile(path.join(bin, 'update.exe'), updater, constants.COPYFILE_EXCL);
    await verifyPerUserSdk(updater);
    await copyFile(
      path.join(bin, 'setup.exe'),
      path.join(scratch, 'per-user-setup.exe'),
      constants.COPYFILE_EXCL,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

// Invoke Microsoft's dotnet host on the exact vpk distribution. Its vendor
// search path is ../../../vendor relative to tools/<tfm>/any/vpk.dll.
async function privatePackTool(dir, scratch, signedUpdater, arch) {
  const archive = path.join(dir, 'vpk.nupkg');
  await download(
    `https://api.nuget.org/v3-flatcontainer/vpk/${vpkVersion}/vpk.${vpkVersion}.nupkg`,
    archive,
  );
  if (
    (await sha256(archive)) !== 'ac9be73846d9a7a76483f8684abd1503cd50703b992727429dcdc045589c5e08'
  )
    throw new Error('Unexpected Velopack CLI distribution.');
  const runtimes = await run('dotnet', ['--list-runtimes'], { capture: true });
  const installed = [...runtimes.matchAll(/^Microsoft\.NETCore\.App (8|9|10)\.\d+\.\d+ \[/gm)].map(
    (match) => Number(match[1]),
  );
  if (installed.length === 0)
    throw new Error('The pinned vpk needs a compatible .NET 8, 9 or 10 runtime.');
  const entry = `tools/net${Math.max(...installed)}.0/any`;
  await run('tar', ['-xf', archive, '-C', dir, entry, 'vendor']);
  for (const [kind, src] of [
    ['update', signedUpdater],
    ['setup', path.join(scratch, 'per-user-setup.exe')],
  ]) {
    const dest = path.join(dir, 'vendor', `${kind}_${arch}.exe`);
    await copyFile(src, dest);
    if ((await sha256(dest)) !== (await sha256(src)))
      throw new Error(`Could not stage the per-user ${kind} helper.`);
  }
  return path.join(dir, entry, 'vpk.dll');
}

export async function packPerUser(scratch, signedUpdater, arch, args) {
  const dir = await mkdtemp(path.join(scratch, 'vpk-'));
  try {
    const vpk = await privatePackTool(dir, scratch, signedUpdater, arch);
    const help = await run('dotnet', [vpk, '-H'], { capture: true });
    if (!help.includes(`Velopack CLI ${vpkVersion},`))
      throw new Error(`Expected vpk ${vpkVersion}.`);
    await run('dotnet', [vpk, ...args]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
