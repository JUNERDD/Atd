import { execFileSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = fileURLToPath(new URL('../../../', import.meta.url));
const targetDir = path.join(workspace, 'target');
const localHelper = path.join(targetDir, 'debug', 'atd-sandbox-helper.exe');

function verifiedHelper(file) {
  if (!path.isAbsolute(file) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`The Windows helper must be an existing absolute executable path: ${file}`);
  }
  return realpathSync.native(file);
}

export function ensureWindowsHelper({ test = false } = {}) {
  if (process.platform !== 'win32') return;
  const override = process.env.AI_WINDOWS_SANDBOX_HELPER;
  if (override !== undefined && !test) {
    verifiedHelper(override);
    return;
  }

  execFileSync(
    'cargo.exe',
    ['build', '--locked', '--target-dir', targetDir, '-p', 'ai-win-sandbox-helper'],
    { cwd: workspace, stdio: 'inherit', windowsHide: true },
  );
  const built = verifiedHelper(localHelper);
  if (override !== undefined && path.relative(built, verifiedHelper(override)) !== '') {
    throw new Error('Windows service tests require the sandbox helper built from this checkout.');
  }
}

if (import.meta.main) ensureWindowsHelper({ test: true });
