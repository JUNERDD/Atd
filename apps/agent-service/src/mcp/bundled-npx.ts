import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export interface BundledNpxLaunch {
  command: string;
  npxCliPath: string;
  cacheDir: string;
  env: Record<string, string>;
}

const moduleRequire = createRequire(import.meta.url);
let npxCliOverrideForTests: string | null | undefined;

/** Test seam to simulate present or missing bundled `npm/bin/npx-cli.js`. */
export function __setBundledNpxPathForTests(override: string | null | undefined): void {
  npxCliOverrideForTests = override;
}

function existingFile(candidate: string): string | null {
  try {
    return fs.statSync(candidate).isFile() ? fs.realpathSync.native(candidate) : null;
  } catch {
    return null;
  }
}

function resolveNpmCliFromRequire(req: NodeRequire): string | null {
  try {
    return existingFile(req.resolve('npm/bin/npx-cli.js'));
  } catch {
    // npm@12+ hides ./bin/* behind its package exports map; ./package.json remains exported.
  }
  try {
    const npmPkg = req.resolve('npm/package.json');
    return existingFile(
      path.join(path.dirname(fs.realpathSync.native(npmPkg)), 'bin', 'npx-cli.js'),
    );
  } catch {
    return null;
  }
}

function walkNodeModulesForNpx(startDir: string): string | null {
  for (let dir = startDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', 'npm', 'bin', 'npx-cli.js');
    const found = existingFile(candidate);
    if (found) return found;
    if (path.dirname(dir) === dir) return null;
  }
}

/** Locates `@atd/app-kit`'s bundled `npm/bin/npx-cli.js` on disk, or null if unavailable. */
export function locateBundledNpxCli(): string | null {
  if (npxCliOverrideForTests !== undefined) return npxCliOverrideForTests;
  try {
    const appKitPkg = moduleRequire.resolve('@atd/app-kit/package.json');
    const appKitReq = createRequire(appKitPkg);
    const viaAppKit =
      resolveNpmCliFromRequire(appKitReq) ??
      walkNodeModulesForNpx(path.dirname(fs.realpathSync.native(appKitPkg))) ??
      walkNodeModulesForNpx(path.dirname(appKitPkg));
    if (viaAppKit) return viaAppKit;
  } catch {
    // Fall back to direct module resolution when app-kit is hoisted differently.
  }
  return resolveNpmCliFromRequire(moduleRequire);
}

/** Appends `nodeDir` to the tail of `currentPath` when not already listed. */
export function appendNodeDir(currentPath: string | undefined, nodeDir: string): string {
  const parts = (currentPath ?? '').split(path.delimiter).filter(Boolean);
  if (!nodeDir || parts.includes(nodeDir)) return parts.join(path.delimiter);
  return [...parts, nodeDir].join(path.delimiter);
}

/**
 * Resolves the bundled `npx` launch fallback using `process.execPath` and `@atd/app-kit`'s
 * `npm/bin/npx-cli.js`, isolating downloads under `<dataDir>/mcp-npx-cache` and silencing
 * interactive npm stdout notices that would corrupt stdio JSON-RPC.
 */
export function resolveBundledNpx(
  dataDir: string,
  baseEnv: Readonly<Record<string, string | undefined>> = process.env,
): BundledNpxLaunch | null {
  const npxCliPath = locateBundledNpxCli();
  if (!npxCliPath) return null;
  const currentPath = baseEnv.PATH ?? baseEnv.Path ?? process.env.PATH;
  return {
    command: process.execPath,
    npxCliPath,
    cacheDir: path.join(dataDir, 'mcp-npx-cache'),
    env: {
      PATH: appendNodeDir(currentPath, path.dirname(process.execPath)),
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
    },
  };
}
