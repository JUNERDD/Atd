#!/usr/bin/env node
/**
 * Verifies what the Release app ships for one architecture, in three modes:
 *
 *   node verify-app.mjs pack --node <node binary> --pack <service pack root> --arch <arm64|x64>
 *   node verify-app.mjs app --app <Atd.app> --feed-url <url> --arm64-feed-url <url>
 *     --public-ed-key <key>
 *   node verify-app.mjs addons --node <node binary> --lock <addons.lock.json>
 *     --dir <archive directory> --arch <arm64|x64>
 *
 * `pack` runs while packaging (prepare-service-pack.mjs): the service pack's required modules,
 * its add-on lock and the absence of what the add-ons ship, the Mach-O rules for its native code
 * and the Node executable, real loads of the native addons with that Node, esbuild, and the
 * offline app toolchain with its sandbox and npm self-checks.
 * `app` runs on a built app: its Info.plist feeds and Sparkle key, the target architecture taken
 * from the main executable, the widget extension, Sparkle, the computer-use driver helper (thinned
 * to that architecture, and started once with its input closed), the Atd for Chrome native
 * messaging host (thinned likewise, its Info.plist flavor keys valid, and started once with no
 * shell to connect to), the Atd for Chrome extension (its build stamp, and its manifest key giving
 * the extension ID in `AtdChromeExtensionID`), the `atd` command line (executable, sealed, set
 * up for Release, and `atd plugin --version` naming the pack's build), and every `pack` check run
 * with the app's own Node, with the Mach-O rules over the whole bundle and every binary's minimum macOS
 * at or below the app's `LSMinimumSystemVersion`. `addons` checks the add-on archives a lock pins
 * (the pack's or the app's own `addons.lock.json`) as found in a directory: digests, format and
 * manifest, then the unpacked browser worker's files and a run of it by the given Node
 * (verify-app/addon-checks.mjs). Any Node may run this script; the checks spawn the Node being
 * verified.
 *
 * Uses Node built-ins and the Command Line Tools (`lipo`, `codesign`, `vtool`, `plutil`) only, so
 * it runs from a checkout without node_modules. Exits 0 when everything holds; otherwise prints
 * the failing file and rule and exits 1.
 */
import { access, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { MACHO_ARCHS } from './arch.mjs';
import { verifyAddons } from './verify-app/addon-checks.mjs';
import { verifyApp } from './verify-app/app-checks.mjs';
import { verifyPack } from './verify-app/pack-checks.mjs';

const MODES = {
  pack: ['node', 'pack', 'arch'],
  app: ['app', 'feed-url', 'arm64-feed-url', 'public-ed-key'],
  addons: ['node', 'lock', 'dir', 'arch'],
};

function readOptions() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries(
      [...new Set(Object.values(MODES).flat())].map((name) => [name, { type: 'string' }]),
    ),
    strict: true,
  });
  const [mode, ...extra] = positionals;
  if (!(mode in MODES) || extra.length > 0)
    throw new Error(`the mode must be ${Object.keys(MODES).join(', ')}.`);
  const missing = MODES[mode].filter((name) => !values[name]);
  const unused = Object.keys(values).filter((name) => !MODES[mode].includes(name));
  if (missing.length > 0) throw new Error(`${mode} needs --${missing.join(', --')}.`);
  if (unused.length > 0) throw new Error(`${mode} does not take --${unused.join(', --')}.`);
  if ((mode === 'pack' || mode === 'addons') && !(values.arch in MACHO_ARCHS))
    throw new Error(`--arch must be arm64 or x64, not ${values.arch}.`);
  return { mode, values };
}

async function verifyBundledNpx(packDir) {
  const packRoot = await realpath(packDir);
  const packReq = createRequire(path.join(packRoot, 'package.json'));
  const appKitPkg = packReq.resolve('@atd/app-kit/package.json');
  const npmPkg = createRequire(appKitPkg).resolve('npm/package.json');
  const npxCli = await realpath(path.join(path.dirname(npmPkg), 'bin', 'npx-cli.js'));
  await access(npxCli);
  if (!npxCli.startsWith(`${packRoot}${path.sep}`))
    throw new Error(`Bundled npm/bin/npx-cli.js resolves outside the pack (${npxCli}).`);
}

try {
  const { mode, values } = readOptions();
  // Absolute, because the checks spawn the verified Node from other working directories.
  if (mode === 'pack') {
    const pack = path.resolve(values.pack);
    await verifyPack({
      node: path.resolve(values.node),
      pack,
      arch: values.arch,
    });
    await verifyBundledNpx(pack);
  } else if (mode === 'addons')
    await verifyAddons({
      node: path.resolve(values.node),
      lock: path.resolve(values.lock),
      dir: path.resolve(values.dir),
      arch: values.arch,
    });
  else {
    const app = path.resolve(values.app);
    await verifyApp({
      app,
      feedUrl: values['feed-url'],
      arm64FeedUrl: values['arm64-feed-url'],
      publicEdKey: values['public-ed-key'],
    });
    await verifyBundledNpx(path.join(app, 'Contents', 'Resources', 'agent-service'));
  }
  process.stdout.write(`verify-app ${mode}: all checks passed\n`);
} catch (error) {
  process.stderr.write(`verify-app: ${error.message}\n`);
  process.exit(1);
}
