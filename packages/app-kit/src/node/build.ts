import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppSurface } from '@atd/agent-contracts';
import { missingSurfaces, surfaceOutputError, surfaceRoot } from './build-surfaces.js';
import {
  missingOutput,
  runBuilder,
  writeRootMarkers,
  type BuildError,
  type DependenciesUsed,
} from './builder-run.js';
import type { DependencyTree } from './deps/store.js';
import type { StagedApp } from './staging.js';
import { manifestAccentColor, manifestSurface, pageStyles, THEME_DIR } from './theme.js';
import {
  loadSandboxToolchain,
  nodeBinary,
  PROVIDED_PACKAGES,
  realpath,
  SERVER_PACKAGES,
  WEB_PACKAGES,
} from './toolchain.js';

/** Step 4 of an app build: the sandboxed Vite build of a staged app. */

export interface BuildAppOptions {
  app: StagedApp;
  /** Receives `web/` and, for an app with a backend, `server/index.mjs`; missing or empty. */
  outDir: string;
  /** Scratch directory for the generated sandbox profile. */
  workDir: string;
  /** The Node binary to run the builder with; defaults to the service's own. */
  nodePath?: string;
  timeoutMs?: number;
  /**
   * The app's dependency tree (`prepareDependencies`): app code may import the declared names,
   * which resolve from it. Absent or null for an app that declares none, which builds as before.
   */
  deps?: Pick<DependencyTree, 'root' | 'names'> | null;
  /**
   * Embedded plugin surfaces to build besides the page, by item name: each from
   * `surfaces/<name>/index.html` into `<outDir>/surfaces/<name>/` (`build-surfaces.ts`). Absent or
   * empty for an app.
   */
  surfaces?: readonly string[];
}

export type BuildResult =
  | {
      ok: true;
      durationMs: number;
      hasServer: boolean;
      log: string;
      depsUsed?: DependenciesUsed;
    }
  | { ok: false; durationMs: number; errors: BuildError[]; log: string };

/**
 * Builds a staged app inside the builder sandbox (`runBuilder`). The manifest's `accentColor` and
 * `window.surface` theme the page's `@atd/ui` styles (`theme.ts`). A dependency tree joins the
 * reads and the load fence, and the module policy resolves the declared names from it. Plugin
 * `surfaces` build after the page, each into its own folder.
 */
export async function buildApp(options: BuildAppOptions): Promise<BuildResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const toolchain = loadSandboxToolchain();
  const node = nodeBinary(options.nodePath);
  await fs.mkdir(options.outDir, { recursive: true });
  if ((await fs.readdir(options.outDir)).length > 0)
    throw new Error(`${options.outDir} must be empty.`);
  const outDir = realpath(options.outDir);
  const stagingDir = options.app.dir;
  let accentColor: string | null;
  let surface: AppSurface;
  try {
    accentColor = await manifestAccentColor(stagingDir);
    surface = await manifestSurface(stagingDir);
  } catch (error) {
    const message = `atd-app.json: ${error instanceof Error ? error.message : String(error)}`;
    const errors: BuildError[] = [{ code: 'invalid_manifest', message, file: 'atd-app.json' }];
    return { ok: false, durationMs: elapsed(), errors, log: '' };
  }
  const surfaces = [...new Set(options.surfaces ?? [])];
  const missing = await missingSurfaces(stagingDir, surfaces);
  if (missing.length) return { ok: false, durationMs: elapsed(), errors: missing, log: '' };
  const viteRoots = [stagingDir, path.join(stagingDir, 'web')];
  await writeRootMarkers([...viteRoots, ...surfaces.map((name) => surfaceRoot(stagingDir, name))]);
  const styles = await pageStyles(outDir, toolchain.cssAliases, accentColor, surface);
  const deps = options.deps ?? null;
  const readRoots = deps ? [...toolchain.readRoots, deps.root] : toolchain.readRoots;

  const verdict = await runBuilder({
    config: {
      kind: 'app',
      stagingDir,
      outDir,
      hasBackend: options.app.hasServer,
      webPackages: WEB_PACKAGES,
      serverPackages: SERVER_PACKAGES,
      fence: [...readRoots, ...styles.generated],
      cssAliases: styles.cssAliases,
      sdk: toolchain.sdk,
      toolchainPackageJson: toolchain.packageJson,
      deps: deps && {
        root: deps.root,
        packageJson: path.join(deps.root, 'package.json'),
        names: deps.names,
      },
      provided: PROVIDED_PACKAGES,
      surfaces,
    },
    readRoots,
    workDir: options.workDir,
    node,
    timeoutMs: options.timeoutMs,
  });
  await fs.rm(path.join(outDir, THEME_DIR), { recursive: true, force: true });
  const { log } = verdict;
  const fail = (errors: BuildError[]): BuildResult => ({
    ok: false,
    durationMs: elapsed(),
    errors,
    log,
  });
  if (!verdict.ok) return fail(verdict.errors);
  const expected = ['web/index.html', ...(options.app.hasServer ? ['server/index.mjs'] : [])];
  const absent = await missingOutput(outDir, expected);
  if (absent) return fail([absent]);
  for (const name of surfaces) {
    const error = await surfaceOutputError(outDir, name);
    if (error) return fail([error]);
  }
  const done = { ok: true as const, durationMs: elapsed(), hasServer: options.app.hasServer, log };
  return verdict.depsUsed ? { ...done, depsUsed: verdict.depsUsed } : done;
}
