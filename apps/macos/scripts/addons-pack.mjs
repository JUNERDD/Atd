#!/usr/bin/env node
/**
 * macOS entrypoint for `pnpm --filter @atd/macos addons:pack`: delegates packing to
 * `scripts/packaging/addons/pack.mjs` while supplying the macOS app manifest for default release
 * versions and the Mach-O native-code rejection check for development add-on verification.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageVersion, runAddonsPackCli } from '../../../scripts/packaging/addons/pack.mjs';
import { assertNoMachO } from './verify-app/macho.mjs';

const macosManifest = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json');

try {
  await runAddonsPackCli({
    defaultVersion: () => packageVersion(macosManifest),
    verifyNativeArchive: assertNoMachO,
  });
} catch (error) {
  process.stderr.write(`addons: ${error.message}\n`);
  process.exit(1);
}
