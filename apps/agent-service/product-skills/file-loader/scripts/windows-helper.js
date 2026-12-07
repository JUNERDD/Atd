// Shared Windows native helper locator and runner for `file-loader` scripts (`ocr.js`, `pdf-pages.js`).
const fs = process.getBuiltinModule('node:fs');
const path = process.getBuiltinModule('node:path');
const { spawnSync } = process.getBuiltinModule('node:child_process');

const HELPER = 'atd-sandbox-helper.exe';

function existsFile(file) {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
}

function packagedInstallDir(nodePath) {
  const nodeDir = path.dirname(nodePath);
  const resources = path.dirname(nodeDir);
  if (
    path.basename(nodePath).toLowerCase() === 'node.exe' &&
    path.basename(nodeDir).toLowerCase() === 'node' &&
    path.basename(resources).toLowerCase() === 'resources'
  ) {
    return path.dirname(resources);
  }
  return undefined;
}

function findCheckoutRoot(startDir) {
  for (let current = path.resolve(startDir); ;) {
    if (
      existsFile(path.join(current, 'pnpm-workspace.yaml')) &&
      existsFile(
        path.join(current, 'apps', 'windows', 'crates', 'ai-win-sandbox-helper', 'Cargo.toml'),
      )
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

export function locateWindowsHelper(scriptPath = process.argv[1] ?? process.cwd()) {
  const install = packagedInstallDir(process.execPath);
  if (install !== undefined) {
    const installed = path.join(install, HELPER);
    if (!fs.lstatSync(installed, { throwIfNoEntry: false })?.isFile()) {
      throw new Error('The packaged Windows sandbox helper is missing.');
    }
    return fs.realpathSync.native(installed);
  }

  const override = process.env.AI_WINDOWS_SANDBOX_HELPER;
  if (override !== undefined) {
    if (!path.isAbsolute(override) || !existsFile(override)) {
      throw new Error('AI_WINDOWS_SANDBOX_HELPER must name an existing absolute executable path.');
    }
    return fs.realpathSync.native(override);
  }

  const checkout = findCheckoutRoot(path.dirname(scriptPath)) ?? findCheckoutRoot(process.cwd());
  if (checkout !== undefined) {
    for (const profile of ['debug', 'release']) {
      const built = path.join(checkout, 'target', profile, HELPER);
      if (existsFile(built)) return fs.realpathSync.native(built);
    }
  }

  throw new Error(
    "The Windows sandbox helper was not found. Run with Atd's bundled Node, build target/debug/atd-sandbox-helper.exe, or set AI_WINDOWS_SANDBOX_HELPER.",
  );
}

export function invokeWindowsHelper(
  args,
  { timeout = 30000, maxBuffer = 4 * 1024 * 1024, failureMessage = 'Windows helper failed.' } = {},
) {
  const helper = locateWindowsHelper();
  const child = spawnSync(helper, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
    maxBuffer,
  });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(child.stderr.trim() || failureMessage);
  return child.stdout.trimEnd();
}
