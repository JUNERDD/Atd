import { parseArgs } from 'node:util';
import { generateKeyPairSync, sign } from 'node:crypto';
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { stageSparseAssets } from '../packaging/sparse-msix/manifest.mjs';
import { hashBytes, root, run } from './build-helpers.mjs';
import {
  buildDebugBrowser,
  compileDebugBrowserWorker,
  prepareDebugBrowser,
} from './debug-browser-addon.mjs';
import { stageChromeExtension } from './stage-extension.mjs';
import { nodePath } from './verify-app/paths.mjs';
import { imageArch } from './verify-app/pe.mjs';

export { compileDebugBrowserWorker, prepareDebugBrowser, root, run, stageChromeExtension };

const programs = [
  ['ai-win-shell', 'atd-shell.exe', 'Atd.exe'],
  ['ai-win-driver', 'atd-computer-driver.exe'],
  ['ai-win-chrome-host', 'atd-chrome-host.exe'],
  ['ai-win-launcher', 'atd-cli-launcher.exe', 'bin/atd.exe'],
  ['ai-win-sandbox-helper', 'atd-sandbox-helper.exe'],
  ['ai-win-explorer-ext', 'atd_explorer_ext.dll'],
].map(([crate, binary, destination = binary]) => ({ crate, binary, destination }));

const DEV_PROGRAM_FILES = ['atd-dev-programs.json', 'atd-dev-programs.sig'];
const WORKER_PAYLOAD = 'computer-browser/addon.json';
const WORKER_ARCHIVE = 'computer-browser/archive';

export function debugReceiptKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]);
  return { privateKey, publicKey, pin: point.toString('hex') };
}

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
      hashes[destination] = hashBytes(await readFile(staged));
  }
  if (release) return;
  if (browser) {
    const node = path.join(layout, nodePath);
    await mkdir(path.dirname(node), { recursive: true });
    await copyFile(browser.node, node);
    const arch = await imageArch(path.join(layout, 'Atd.exe'));
    if (arch !== browser.arch || (await imageArch(node)) !== arch)
      throw new Error(
        'The staged Node executable and browser add-on must match the Atd architecture.',
      );
    hashes[nodePath] = hashBytes(await readFile(node));
    hashes[WORKER_PAYLOAD] = browser.manifest;
    hashes[WORKER_ARCHIVE] = browser.archive;
  }
  const receipt = Buffer.from(JSON.stringify(hashes));
  const signature = sign('sha256', receipt, { key: debugProgramsKey, dsaEncoding: 'ieee-p1363' });
  await writeFile(path.join(layout, DEV_PROGRAM_FILES[1]), signature);
  await writeFile(path.join(layout, DEV_PROGRAM_FILES[0]), receipt);
}

async function vite(directory, flags, signal) {
  const require = createRequire(path.join(directory, 'package.json'));
  const cli = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
  await run(process.execPath, [cli, 'build', ...flags], { cwd: directory, signal });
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
      browser = await buildDebugBrowser(binaries, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      console.warn(`The optional debug browser worker is unavailable: ${error.message}`);
    }
  }
  const stage = (activeBrowser) =>
    stagePrograms(binaries, layout, {
      release,
      debugProgramsKey: key?.privateKey,
      browser: activeBrowser,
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
