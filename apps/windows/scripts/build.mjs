import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = fileURLToPath(new URL('../../../', import.meta.url));

const programs = [
  { crate: 'ai-win-shell', binary: 'atd-shell.exe', destination: 'Atd.exe' },
  {
    crate: 'ai-win-driver',
    binary: 'atd-computer-driver.exe',
    destination: 'atd-computer-driver.exe',
  },
  {
    crate: 'ai-win-chrome-host',
    binary: 'atd-chrome-host.exe',
    destination: 'atd-chrome-host.exe',
  },
  { crate: 'ai-win-launcher', binary: 'atd-cli-launcher.exe', destination: 'bin/atd.exe' },
  {
    crate: 'ai-win-sandbox-helper',
    binary: 'atd-sandbox-helper.exe',
    destination: 'atd-sandbox-helper.exe',
  },
];

export function debugReceiptKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]);
  return { privateKey, publicKey, pin: point.toString('hex') };
}

export async function stagePrograms(binaries, layout, { release, debugProgramsKey }) {
  const hashes = {};
  await mkdir(path.join(layout, 'bin'), { recursive: true });
  for (const { binary, destination } of programs) {
    const staged = path.join(layout, destination);
    await copyFile(path.join(binaries, binary), staged);
    if (
      !release &&
      ['Atd.exe', 'atd-computer-driver.exe', 'atd-chrome-host.exe'].includes(destination)
    ) {
      hashes[destination] = createHash('sha256')
        .update(await readFile(staged))
        .digest('hex');
    }
  }
  if (!release) {
    const receipt = Buffer.from(JSON.stringify(hashes));
    const signature = sign('sha256', receipt, { key: debugProgramsKey, dsaEncoding: 'ieee-p1363' });
    await writeFile(path.join(layout, 'atd-dev-programs.sig'), signature);
    await writeFile(path.join(layout, 'atd-dev-programs.json'), receipt);
  }
}

export async function stageChromeExtension(source, layout) {
  const extension = path.join(layout, 'resources', 'chrome-extension');
  await rm(extension, { recursive: true, force: true });
  await cp(source, extension, { recursive: true });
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

export async function build({ release = false, output, signal } = {}) {
  if (process.platform !== 'win32') {
    if (release || output) throw new Error('Staging Windows executables requires Windows.');
    await run('cargo', ['build', '--locked', '--package', 'ai-win-*'], { signal });
    return;
  }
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
  const key = release ? undefined : debugReceiptKey();
  const env = key ? { ...process.env, ATD_WINDOWS_DEV_PROGRAMS_P256: key.pin } : process.env;
  await run('cargo', args, { signal, env });
  if (release) {
    const extension = path.join(root, 'apps', 'chrome-extension');
    const extensionRequire = createRequire(path.join(extension, 'package.json'));
    const extensionVite = path.join(
      path.dirname(extensionRequire.resolve('vite/package.json')),
      'bin',
      'vite.js',
    );
    await run(process.execPath, [extensionVite, 'build', '--mode', 'release'], {
      cwd: extension,
      signal,
    });
    await stageChromeExtension(path.join(extension, 'dist', 'release'), layout);
    const desktop = path.join(root, 'apps', 'desktop');
    const require = createRequire(path.join(desktop, 'package.json'));
    const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
    await run(process.execPath, [vite, 'build'], { cwd: desktop, signal });
    const renderer = path.join(layout, 'resources', 'renderer');
    await rm(renderer, { recursive: true, force: true });
    await cp(path.join(desktop, 'dist-native'), renderer, { recursive: true });
  }
  const binaries = path.join(target, process.env.CARGO_BUILD_TARGET || '', profile);
  await stagePrograms(binaries, layout, { release, debugProgramsKey: key?.privateKey });
  return layout;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flags = process.argv.slice(2);
  if (flags.some((flag) => flag !== '--release')) throw new Error('Usage: build.mjs [--release]');
  await build({ release: flags.includes('--release') });
}
