import { cp, lstat, mkdir, readdir, rename } from 'node:fs/promises';
import path from 'node:path';
import {
  buildPlugin,
  PLUGIN_RUNTIME_ENTRY,
  PLUGIN_RUNTIME_SOURCE,
  preparePluginStaging,
  typecheckPlugin,
  type StagedPlugin,
  type TypecheckResult,
} from '@atd/app-kit/node';
import { errorMessage } from '@atd/agent-contracts';
import { normalizePlugin, type NormalizedPlugin, type PluginDiagnostic } from '@atd/plugin-kit';
import { createNodeFs } from '@atd/plugin-kit/node';

/**
 * The published bundle of a plugin build (C40 §4, §9), assembled in the build's scratch
 * directory, never in the task folder. A plugin with runtime code (`runtime/index.ts`) or
 * surfaces (`surfaces/<name>/index.html`) goes through app-kit: its staging refusals, then the
 * type check and the build. One with neither skips app-kit and is checked by plugin-kit alone.
 * Either way the bundle holds the manifest and declarative content as written, the built
 * `runtime/index.mjs` and `surfaces/<name>/`, and `source/`, the source as staged, which
 * `scaffold {from}` restores.
 */

/** The bundle folder of the source snapshot; a source of its own by that name is refused. */
export const SOURCE_SNAPSHOT = 'source';
/** Never part of a declarative source, as the installer's copy skips them too. */
const SKIPPED = new Set(['.git', 'node_modules']);

/** A staged source: its directory, and app-kit's staged plugin when it has code to build. */
export interface StagedSource {
  dir: string;
  code: StagedPlugin | null;
}

export type Outcome<T> = { ok: true; value: T } | { ok: false; errors: string[]; log?: string };

/** Bounds of reported lines: the build record's (results.ts) and the project report's. */
export const LINE_CHARS = 4000;
const MAX_LINES = 200;

export function clipLines(values: readonly string[], max = MAX_LINES): string[] {
  return values.slice(0, max).map((line) => line.slice(0, LINE_CHARS));
}

/** `file:line:column TSxxxx message`, as type errors are reported. */
export function typeErrors(result: TypecheckResult): string[] {
  return result.diagnostics.map(
    (item) => `${item.file}:${item.line}:${item.column} ${item.code} ${item.message}`,
  );
}

/** plugin-kit's diagnostics of a bundle, one line each. */
export function diagnosticLines(diagnostics: readonly PluginDiagnostic[]): string[] {
  return diagnostics.map(
    (item) => `${item.level} ${item.code}${item.path ? ` ${item.path}` : ''}: ${item.message}`,
  );
}

/** A build or staging error as the agent reads it: `file: message (code)`. */
export function errorText(error: { code: string; message: string; file?: string }): string {
  return `${error.file ? `${error.file}: ` : ''}${error.message} (${error.code})`;
}

async function exists(file: string): Promise<boolean> {
  return (await lstat(file).catch(() => null)) !== null;
}

/** Whether the source has code for app-kit: the runtime source or a surface page. */
async function hasCode(folder: string): Promise<boolean> {
  if (await exists(path.join(folder, PLUGIN_RUNTIME_SOURCE))) return true;
  const surfaces = await readdir(path.join(folder, 'surfaces')).catch((): string[] => []);
  for (const name of surfaces)
    if (await exists(path.join(folder, 'surfaces', name, 'index.html'))) return true;
  return false;
}

/** Copies a declarative source, refusing links and special files as app staging does. */
async function copyDeclarative(folder: string, staging: string): Promise<Outcome<string>> {
  const errors: string[] = [];
  await cp(folder, staging, {
    recursive: true,
    filter: async (file) => {
      if (SKIPPED.has(path.basename(file))) return false;
      const stats = await lstat(file);
      if (stats.isFile() || stats.isDirectory()) return true;
      const relative = path.relative(folder, file).split(path.sep).join('/');
      errors.push(
        `${relative}: only regular files and folders are published (symlink or special file).`,
      );
      return false;
    },
  });
  return errors.length ? { ok: false, errors } : { ok: true, value: staging };
}

/**
 * Validates and copies the task's plugin source into `staging`. Refuses a missing source, a
 * folder named like the snapshot, and what app-kit's staging refuses when it has code.
 */
export async function stageSource(folder: string, staging: string): Promise<Outcome<StagedSource>> {
  const stats = await lstat(folder).catch(() => null);
  if (!stats?.isDirectory()) return { ok: false, errors: ['The plugin folder does not exist.'] };
  if (await exists(path.join(folder, SOURCE_SNAPSHOT)))
    return {
      ok: false,
      errors: [
        `${SOURCE_SNAPSHOT}/ is reserved for the source snapshot the build adds; rename it.`,
      ],
    };
  if (!(await hasCode(folder))) {
    const copied = await copyDeclarative(folder, staging);
    return copied.ok ? { ok: true, value: { dir: staging, code: null } } : copied;
  }
  const staged = await preparePluginStaging(folder, staging);
  if (!staged.ok) return { ok: false, errors: staged.errors.map(errorText) };
  return { ok: true, value: { dir: staged.plugin.dir, code: staged.plugin } };
}

/**
 * Normalizes `dir` as plugin-kit installs it; it must be an Agent Plugins bundle. Throws with
 * the manifest's problem when it cannot be read as one.
 */
export async function readBundle(dir: string): Promise<NormalizedPlugin> {
  const plugin = await normalizePlugin(createNodeFs(dir), { fallbackName: 'plugin' }).catch(
    (error: unknown) => {
      throw new Error(`plugin.json: ${errorMessage(error)}`);
    },
  );
  if (plugin.format !== 'agent-plugins')
    throw new Error('plugin.json: a plugin built in Atd is an Agent Plugins bundle (plugin.json).');
  return plugin;
}

export interface Assembled {
  bundle: string;
  /** The type check of the code; absent for a declarative plugin. */
  typecheck?: TypecheckResult;
}

/**
 * Lays out the bundle in `<work>/bundle`. The snapshot is copied before the build runs, so the
 * builder's root markers never reach it; the code folders of the source (`runtime/` with runtime
 * code, `surfaces/` with surfaces) are replaced by what the build wrote. A failed build answers
 * every error and the builder's log; type errors never fail it.
 */
export async function assembleBundle(
  source: StagedSource,
  work: string,
): Promise<Outcome<Assembled>> {
  const bundle = path.join(work, 'bundle');
  await mkdir(bundle, { recursive: true });
  await cp(source.dir, path.join(bundle, SOURCE_SNAPSHOT), { recursive: true });
  const { code } = source;
  if (!code) {
    await cp(source.dir, bundle, { recursive: true });
    return { ok: true, value: { bundle } };
  }
  const out = path.join(work, 'out');
  const [typecheck, built] = await Promise.all([
    typecheckPlugin({ plugin: code, workDir: path.join(work, 'typecheck') }),
    buildPlugin({ plugin: code, outDir: out, workDir: path.join(work, 'build') }),
  ]);
  if (!built.ok) return { ok: false, errors: built.errors.map(errorText), log: built.log };
  const replaced = new Set([
    ...(code.hasRuntime ? ['runtime'] : []),
    ...(code.surfaces.length ? ['surfaces'] : []),
  ]);
  await cp(code.dir, bundle, {
    recursive: true,
    filter: (file) => !replaced.has(path.relative(code.dir, file)),
  });
  for (const folder of replaced) await rename(path.join(out, folder), path.join(bundle, folder));
  return { ok: true, value: { bundle, typecheck } };
}

/**
 * What the built bundle must agree on with its source: runtime code builds the entry the
 * manifest names, and a runtime is declared only with runtime code to build it from (C40 §4, §7).
 */
export function bundleErrors(plugin: NormalizedPlugin, source: StagedSource): string[] {
  const entry = plugin.atd?.runtime?.entry;
  if (source.code?.hasRuntime) {
    return entry === PLUGIN_RUNTIME_ENTRY
      ? []
      : [
          `plugin.json: ${PLUGIN_RUNTIME_SOURCE} builds ${PLUGIN_RUNTIME_ENTRY}; set extensions["best.atd"].runtime.entry to it.`,
        ];
  }
  return entry === undefined
    ? []
    : [
        `plugin.json: best.atd.runtime needs ${PLUGIN_RUNTIME_SOURCE}, which the build compiles to ${PLUGIN_RUNTIME_ENTRY}.`,
      ];
}

/** Surfaces the build made that no surface of the manifest shows: a likely typo, reported. */
export function unusedSurfaces(plugin: NormalizedPlugin, source: StagedSource): string[] {
  const documents = new Set(
    plugin.components.flatMap((component) =>
      component.kind === 'surface' ? [component.document] : [],
    ),
  );
  return (source.code?.surfaces ?? [])
    .filter((name) => !documents.has(`surfaces/${name}/index.html`))
    .map((name) => `surfaces/${name} was built, but no surface in plugin.json uses it.`);
}
