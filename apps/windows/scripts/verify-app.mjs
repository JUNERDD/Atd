#!/usr/bin/env node
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { verifyApp } from './verify-app/app.mjs';
import { verifyWindowsAddons } from './verify-app/browser.mjs';
import { withIsolatedEnvironment } from './verify-app/native.mjs';
import { physicalLayout } from './verify-app/paths.mjs';
import { verifyPack } from './verify-app/pack.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      arch: { type: 'string', default: process.arch },
      layout: { type: 'string', default: path.join(root, 'target/windows-app/release') },
      'addons-dir': { type: 'string', default: path.join(root, 'tmp/windows-addons-release') },
      flavor: { type: 'string', default: 'release' },
      'base-msix': { type: 'string' },
      'explorer-msix': { type: 'string' },
      'widgets-board': { type: 'boolean' },
      signer: { type: 'string' },
      unsigned: { type: 'boolean', default: false },
      installer: { type: 'string' },
    },
  });
  const [mode] = positionals;
  const { arch, flavor, unsigned } = values;
  const signer = values.signer ?? (unsigned ? undefined : process.env.ATD_WINDOWS_PUBLISHER_SHA256);
  if (positionals.length !== 1 || !['app', 'pack', 'addons'].includes(mode))
    throw new Error(
      'Usage: verify-app.mjs pack|addons|app [--layout PATH] [--arch x64|arm64] [--addons-dir PATH]',
    );
  if (!['x64', 'arm64'].includes(arch) || arch !== process.arch)
    throw new Error(
      'The verifier must run on native Windows Node matching the target architecture.',
    );
  if (!['release', 'debug'].includes(flavor)) throw new Error('Expected release or debug flavor.');
  if (signer !== undefined && !/^[a-f0-9]{64}$/.test(signer))
    throw new Error('--signer must be the lowercase DER SHA-256 of the approved leaf.');
  if ((signer || values.installer) && unsigned)
    throw new Error('A signed installer or publisher pin conflicts with --unsigned.');
  if (mode === 'app' && !unsigned && !signer)
    throw new Error(
      'App verification requires the approved signer. Use --unsigned for a pre-sign layout.',
    );
  if (values.installer && !signer) throw new Error('Installer verification requires --signer.');
  if (mode === 'app' && process.env.ATD_WINDOWS_ISOLATED_TESTS !== '1')
    throw new Error(
      'App process verification requires a disposable Windows test environment (ATD_WINDOWS_ISOLATED_TESTS=1).',
    );

  const layout = await physicalLayout(values.layout);
  const addonsDir = path.resolve(values['addons-dir']);
  await withIsolatedEnvironment(layout, async ({ env, root: temporary }) => {
    if (mode === 'pack') return verifyPack({ layout, arch, env });
    if (mode === 'app') {
      const base = path.resolve(values['base-msix'] ?? path.join(layout, 'Atd.Base.msix'));
      const modern = path.resolve(
        values['explorer-msix'] ?? path.join(layout, 'Atd.Explorer.msix'),
      );
      const explorer = (await stat(modern, { throwIfNoEntry: false })) ? modern : undefined;
      if ((flavor === 'release' || values['explorer-msix']) && !explorer)
        throw new Error(`Missing modern Explorer package: ${modern}.`);
      await verifyApp({
        layout,
        arch,
        flavor,
        env,
        temp: temporary,
        base,
        explorer,
        signer,
        widgets: values['widgets-board'],
        installer: values.installer && path.resolve(values.installer),
      });
      await verifyPack({ layout, arch, env });
    }
    await verifyWindowsAddons({
      layout,
      addonsDir,
      arch,
      env,
      temporary,
      assertReleaseShell: mode === 'app' && flavor === 'release',
    });
  });
}

try {
  await main();
} catch (error) {
  console.error(`verify-app: ${error.message}`);
  process.exitCode = 1;
}
