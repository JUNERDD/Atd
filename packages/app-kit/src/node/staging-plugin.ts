import { SURFACE_NAME } from './build-surfaces.js';
import { missingFiles, stageSource, type StagingError, type StagingRules } from './staging.js';

/**
 * Staging of a plugin's source (C40 §4): a task's `plugin/` folder holds `plugin.json` (Agent
 * Plugins with `best.atd`), its declarative content, optional runtime code (`runtime/index.ts`,
 * built to the `runtime/index.mjs` the manifest's `best.atd.runtime.entry` names) and optional
 * surfaces (`surfaces/<name>/index.html` with their sources, built in place of that folder). It
 * passes the same refusals and limits as an app source; only the required files differ.
 */

/** The runtime source a plugin's code starts from. */
export const PLUGIN_RUNTIME_SOURCE = 'runtime/index.ts';
/** A surface page: the `index.html` directly inside a folder of `surfaces/`. */
const SURFACE_PAGE = /^surfaces\/([^/]+)\/index\.html$/;

/**
 * A plugin source that passed staging. Only `preparePluginStaging` makes one, so `buildPlugin`
 * and `typecheckPlugin` cannot be pointed at an unchecked directory.
 */
export class StagedPlugin {
  readonly #dir: string;
  /** Whether the plugin has runtime code (`PLUGIN_RUNTIME_SOURCE`). */
  readonly hasRuntime: boolean;
  /** The surfaces to build: each folder of `surfaces/` holding an `index.html`, sorted. */
  readonly surfaces: readonly string[];
  readonly files: number;
  readonly bytes: number;
  constructor(
    dir: string,
    hasRuntime: boolean,
    surfaces: readonly string[],
    files: number,
    bytes: number,
  ) {
    this.#dir = dir;
    this.hasRuntime = hasRuntime;
    this.surfaces = surfaces;
    this.files = files;
    this.bytes = bytes;
  }
  /** The staging directory (a realpath). */
  get dir(): string {
    return this.#dir;
  }
}

export type PluginStagingResult =
  | { ok: true; plugin: StagedPlugin }
  | { ok: false; errors: StagingError[] };

/** The folder names of the surface pages among `paths`, sorted. */
function surfaceFolders(paths: readonly string[]): string[] {
  return paths.flatMap((file) => SURFACE_PAGE.exec(file)?.[1] ?? []).sort();
}

const PLUGIN_RULES: StagingRules = {
  subject: 'plugin',
  check: (paths) => [
    ...missingFiles(paths, ['plugin.json']),
    // A folder the builder could not take as a surface would otherwise ship unbuilt.
    ...surfaceFolders(paths)
      .filter((name) => !SURFACE_NAME.test(name))
      .map((name): StagingError => {
        const file = `surfaces/${name}`;
        const message = `${file}: a surface folder is named like a plugin item (letters, digits, "_" and "-", starting with a letter or digit).`;
        return { code: 'invalid_name', path: file, message };
      }),
  ],
};

/**
 * Validates a plugin source and copies it into `stagingDir` (missing or empty): the refusals and
 * limits of `stageSource` (config files, hidden files, symlinks, `node_modules`, executables,
 * Tailwind directives, 8 MiB per file, 16 MiB and 2000 files in all), plus `plugin.json` and
 * surface folders named like plugin items. Nothing is copied unless the source passes.
 */
export async function preparePluginStaging(
  srcDir: string,
  stagingDir: string,
): Promise<PluginStagingResult> {
  const staged = await stageSource(srcDir, stagingDir, PLUGIN_RULES);
  if (!staged.ok) return staged;
  const { dir, paths, bytes } = staged.source;
  const hasRuntime = paths.includes(PLUGIN_RUNTIME_SOURCE);
  const plugin = new StagedPlugin(dir, hasRuntime, surfaceFolders(paths), paths.length, bytes);
  return { ok: true, plugin };
}
