import fs from 'node:fs/promises';
import { missingSurfaces, surfaceOutputError, surfaceRoot } from './build-surfaces.js';
import {
  missingOutput,
  runBuilder,
  writeRootMarkers,
  type BuildError,
  type BuilderVerdict,
} from './builder-run.js';
import type { StagedPlugin } from './staging-plugin.js';
import {
  loadSandboxToolchain,
  nodeBinary,
  PROVIDED_PACKAGES,
  realpath,
  WEB_PACKAGES,
} from './toolchain.js';

/**
 * The code half of a plugin build (C40 §4, §9): the runtime entry and the surfaces of a staged
 * plugin, built in the builder sandbox like an app. The manifest and declarative content are not
 * the builder's: the caller validates `plugin.json` with plugin-kit and assembles the bundle from
 * them and these outputs.
 */

/** The built runtime entry, which `best.atd.runtime.entry` names. */
export const PLUGIN_RUNTIME_ENTRY = 'runtime/index.mjs';

export interface BuildPluginOptions {
  plugin: StagedPlugin;
  /**
   * Receives `runtime/index.mjs` when the plugin has runtime code and `surfaces/<name>/` per
   * surface; missing or empty.
   */
  outDir: string;
  /** Scratch directory for the generated sandbox profile. */
  workDir: string;
  /** The Node binary to run the builder with; defaults to the service's own. */
  nodePath?: string;
  timeoutMs?: number;
}

export type BuildPluginResult =
  | { ok: true; durationMs: number; log: string }
  | { ok: false; durationMs: number; errors: BuildError[]; log: string };

/**
 * Builds a staged plugin's code: `runtime/index.ts` into one ESM `runtime/index.mjs` with every
 * import inlined, `@atd/app-kit/plugin` resolved and `node:` built-ins left to Node; each surface
 * as the surface pass builds it (`build-surfaces.ts`). Plugins take no npm packages (C40 §7): the
 * runtime may import only its SDK and `node:` built-ins, surfaces only what app pages may, and
 * anything else fails as `import_not_allowed`. A plugin with neither runtime code nor surfaces
 * builds nothing. The Vite root markers the build writes into the staged source are removed
 * afterwards, so the staged directory holds the source as staged again.
 */
export async function buildPlugin(options: BuildPluginOptions): Promise<BuildPluginResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const { plugin } = options;
  await fs.mkdir(options.outDir, { recursive: true });
  if ((await fs.readdir(options.outDir)).length > 0)
    throw new Error(`${options.outDir} must be empty.`);
  if (!plugin.hasRuntime && plugin.surfaces.length === 0)
    return { ok: true, durationMs: elapsed(), log: '' };
  const toolchain = loadSandboxToolchain();
  const outDir = realpath(options.outDir);
  const stagingDir = plugin.dir;
  const surfaces = plugin.surfaces;
  const missing = await missingSurfaces(stagingDir, surfaces);
  if (missing.length) return { ok: false, durationMs: elapsed(), errors: missing, log: '' };

  const markers = await writeRootMarkers([
    stagingDir,
    ...surfaces.map((name) => surfaceRoot(stagingDir, name)),
  ]);
  let verdict: BuilderVerdict;
  try {
    verdict = await runBuilder({
      config: {
        kind: 'plugin',
        stagingDir,
        outDir,
        hasBackend: plugin.hasRuntime,
        webPackages: WEB_PACKAGES,
        serverPackages: [],
        fence: toolchain.readRoots,
        cssAliases: toolchain.cssAliases,
        sdk: toolchain.sdk,
        toolchainPackageJson: toolchain.packageJson,
        deps: null,
        provided: PROVIDED_PACKAGES,
        surfaces,
      },
      readRoots: toolchain.readRoots,
      workDir: options.workDir,
      node: nodeBinary(options.nodePath),
      timeoutMs: options.timeoutMs,
    });
  } finally {
    for (const file of markers) await fs.rm(file, { force: true });
  }
  const { log } = verdict;
  const fail = (errors: BuildError[]): BuildPluginResult => ({
    ok: false,
    durationMs: elapsed(),
    errors,
    log,
  });
  if (!verdict.ok) return fail(verdict.errors);
  const absent = await missingOutput(outDir, plugin.hasRuntime ? [PLUGIN_RUNTIME_ENTRY] : []);
  if (absent) return fail([absent]);
  for (const name of surfaces) {
    const error = await surfaceOutputError(outDir, name);
    if (error) return fail([error]);
  }
  return { ok: true, durationMs: elapsed(), log };
}
