/**
 * The `atd` command line in Contents/Resources/bin (apps/macos/Launcher): present and executable,
 * sealed by the bundle's signature, filled in with the installed profile and no checkout (what
 * Launcher/install.sh writes for Release), and able to run the embedded CLI, whose
 * `atd plugin --version` must name the service pack's build.
 */
import { access, constants, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { CHILD_ENV } from '../../../../scripts/packaging/verify-app/pack-layout.mjs';

export const LAUNCHER = path.join('bin', 'atd');

export async function verifyLauncher({ app, resources, pack }) {
  const launcher = path.join(resources, LAUNCHER);
  await access(launcher, constants.X_OK).catch(() => {
    throw new Error(`${launcher} is missing or not executable.`);
  });
  const lines = (await readFile(launcher, 'utf8')).split('\n');
  if (!lines.includes("profile='installed'") || !lines.includes("checkout=''"))
    throw new Error(
      `${launcher} is not set up for a Release app (installed profile, no checkout).`,
    );

  const sealed = spawnSync(
    'plutil',
    [
      '-extract',
      `files2.Resources/${LAUNCHER}`,
      // XML, because the entry holds its hashes as data, which JSON cannot carry.
      'xml1',
      '-o',
      '-',
      path.join(app, 'Contents', '_CodeSignature', 'CodeResources'),
    ],
    { encoding: 'utf8' },
  );
  if (sealed.status !== 0) throw new Error(`${launcher} is not sealed by the bundle's signature.`);

  const { buildId } = JSON.parse(await readFile(path.join(pack, 'build-info.json'), 'utf8'));
  const run = spawnSync(launcher, ['plugin', '--version', '--json'], {
    encoding: 'utf8',
    env: CHILD_ENV,
  });
  let version;
  try {
    version = JSON.parse(run.stdout);
  } catch {
    version = undefined;
  }
  if (run.status !== 0 || version?.build !== buildId)
    throw new Error(
      `${launcher} plugin --version failed (exit ${run.status}): ${run.stdout.trim()} ${run.stderr.trim()}`,
    );
  process.stdout.write(`${launcher}: runs the pack's CLI (build ${buildId})\n`);
}
