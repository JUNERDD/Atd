import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const GROUP = 'ATD_WINDOWS_TEST_LOCAL_APP_DATA_GROUP';
const PREFIX = 'atd-windows-tests-';

function cleanup(root) {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

function temporaryRoot() {
  return realpathSync.native(tmpdir());
}

function beginProfile() {
  if (process.platform !== 'win32') return;
  const temporary = temporaryRoot();
  const group = process.env[GROUP];
  if (group === undefined) {
    const root = mkdtempSync(path.join(temporary, PREFIX));
    process.env.LOCALAPPDATA = root;
    // A direct file or harness invocation has no package runner to reap its profile.
    process.once('exit', () => cleanup(root));
    return;
  }

  const parent = realpathSync.native(group);
  const relative = path.relative(temporary, parent);
  if (!relative.startsWith(PREFIX) || relative.includes(path.sep))
    throw new Error('The Windows test profile root must be an owned temporary directory.');
  // Package test files run in separate Node processes. The runner owns and removes the group.
  process.env.LOCALAPPDATA = mkdtempSync(path.join(parent, 'process-'));
}

function runPackageTests(patterns) {
  const group =
    process.platform === 'win32' ? mkdtempSync(path.join(temporaryRoot(), PREFIX)) : undefined;
  try {
    const args = group ? ['--import', import.meta.url, '--test'] : ['--test'];
    const result = spawnSync(process.execPath, [...args, ...patterns], {
      env: group ? { ...process.env, [GROUP]: group } : process.env,
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.signal) throw new Error(`The package test runner exited with ${result.signal}.`);
    process.exitCode = result.status ?? 1;
  } finally {
    if (group) cleanup(group);
  }
}

if (import.meta.main) runPackageTests(process.argv.slice(2));
else beginProfile();
