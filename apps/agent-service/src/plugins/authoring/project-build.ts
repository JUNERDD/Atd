import { randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, realpath, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { TypecheckResult } from '@atd/app-kit/node';
import {
  errorMessage,
  type PluginDevReport,
  type PluginDevReview,
  type PluginDevTypecheck,
} from '@atd/agent-contracts';
import { reviewHosts, type NormalizedPlugin } from '@atd/plugin-kit';
import {
  assembleBundle,
  bundleErrors,
  clipLines,
  diagnosticLines,
  readBundle,
  stageSource,
  typeErrors,
  unusedSurfaces,
  type Outcome,
} from './bundle.js';
import { bundleScope } from './review.js';

/**
 * A plugin project developed outside Atd (`atd plugin init`): the source in `<project>/plugin`,
 * the CLI's state in `<project>/.atd`. `checkProject` runs the pipeline `plugin build` runs for a
 * task's plugin (staging, type check, build, the bundle's manifest) in a scratch directory;
 * `buildProject` then lays the bundle out as `<project>/.atd/build`, the local folder Atd installs
 * from, through `.atd/build.next`. Both answer the report `atd plugin check|build --json` prints,
 * whether the service ran them (developer routes) or the CLI did while Atd was not running.
 * Nothing else in the project is written, and nothing is installed.
 */

export const PROJECT_SOURCE = 'plugin';
export const PROJECT_STATE = '.atd';
const BUILD = 'build';
const BUILD_NEXT = 'build.next';
/** Type errors a report lists. */
const TYPE_ERRORS = 50;
const LOG_CHARS = 16000;
/** Added when staging refuses files: the project keeps its tooling beside `plugin/`. */
const TOOLING_NOTE =
  'plugin/ holds only what the plugin publishes; keep repository tooling (package.json, lint and TypeScript configuration, tests, dotfiles) beside it in the project folder.';

export interface ProjectRun {
  ran: PluginDevReport['ran'];
  /** Where the run's scratch directory goes (`build-<uuid>`); the run removes it. */
  workRoot: string;
  /** Notes the caller adds to the report, such as a type snapshot from another Atd build. */
  notes?: readonly string[];
}

/** `<project>/.atd/build`: the assembled plugin, which Atd installs and reinstalls from. */
export function projectBuildDir(project: string): string {
  return path.join(project, PROJECT_STATE, BUILD);
}

/** Checks `project` (absolute) as a build would, writing nothing in it. */
export function checkProject(project: string, run: ProjectRun): Promise<PluginDevReport> {
  return runProject(project, run, false);
}

/** Checks `project` (absolute), then replaces `<project>/.atd/build` with the new bundle. */
export function buildProject(project: string, run: ProjectRun): Promise<PluginDevReport> {
  return runProject(project, run, true);
}

/** Why `project` is not a project folder, or null. */
async function projectProblem(project: string): Promise<string | null> {
  if (!path.isAbsolute(project)) return 'The project folder must be an absolute path.';
  const manifest = path.join(project, PROJECT_SOURCE, 'plugin.json');
  const stats = await lstat(manifest).catch(() => null);
  return stats?.isFile()
    ? null
    : `${manifest} does not exist; \`atd plugin init\` lays a project out.`;
}

function typecheckOf(result: TypecheckResult): PluginDevTypecheck {
  return {
    ok: result.ok,
    errorCount: result.errorCount,
    errors: clipLines(typeErrors(result), TYPE_ERRORS),
    ...(result.failure ? { failure: clipLines([result.failure])[0] } : {}),
  };
}

/** What installing the bundle asks the user to review, as the installer computes its scope. */
function reviewOf(plugin: NormalizedPlugin): PluginDevReview {
  const scope = bundleScope(plugin);
  const runtime = plugin.atd?.runtime;
  return {
    kinds: [...scope.kinds],
    capabilities: scope.permissions.capabilities,
    ...reviewHosts(scope.permissions),
    hooks: scope.permissions.hooks,
    ...(runtime
      ? {
          runtime: {
            entry: runtime.entry,
            activation: runtime.activation,
            resident: runtime.resident,
          },
        }
      : {}),
    executables: [...scope.executables],
  };
}

/**
 * Replaces `<root>/.atd/build` with `bundle`. A `.atd` that is a link or a file is refused, so a
 * build never writes outside the project's own state folder.
 */
async function publish(root: string, bundle: string): Promise<Outcome<string>> {
  const state = path.join(root, PROJECT_STATE);
  const stats = await lstat(state).catch(() => null);
  if (stats && !stats.isDirectory())
    return { ok: false, errors: [`${state} must be a folder of the project, not a link or file.`] };
  await mkdir(state, { recursive: true });
  const next = path.join(state, BUILD_NEXT);
  const target = path.join(state, BUILD);
  await rm(next, { recursive: true, force: true });
  await cp(bundle, next, { recursive: true });
  await rm(target, { recursive: true, force: true });
  await rename(next, target);
  return { ok: true, value: target };
}

async function runProject(
  project: string,
  run: ProjectRun,
  write: boolean,
): Promise<PluginDevReport> {
  const given = clipLines(run.notes ?? []);
  const fail = (
    errors: readonly string[],
    extra: Partial<PluginDevReport> = {},
    notes: readonly string[] = [],
  ): PluginDevReport => ({
    ok: false,
    ran: run.ran,
    project,
    diagnostics: [],
    ...extra,
    errors: clipLines(errors),
    notes: clipLines([...given, ...notes]),
  });
  const problem = await projectProblem(project);
  if (problem) return fail([problem]);
  const root = await realpath(project);
  const work = path.join(run.workRoot, `build-${randomUUID()}`);
  await mkdir(work, { recursive: true });
  try {
    const staged = await stageSource(path.join(root, PROJECT_SOURCE), path.join(work, 'staging'));
    if (!staged.ok) return fail(staged.errors, {}, [TOOLING_NOTE]);
    const source = staged.value;
    const manifest = await readBundle(source.dir).catch((error: unknown) => errorMessage(error));
    if (typeof manifest === 'string') return fail([manifest]);
    const { name, version } = manifest.manifest;
    const named = { pluginId: name, ...(version === undefined ? {} : { version }) };

    const assembled = await assembleBundle(source, work);
    if (!assembled.ok)
      return fail(assembled.errors, {
        ...named,
        ...(assembled.log ? { log: assembled.log.slice(-LOG_CHARS) } : {}),
      });
    const { bundle, typecheck } = assembled.value;
    const checked = { ...named, ...(typecheck ? { typecheck: typecheckOf(typecheck) } : {}) };
    const plugin = await readBundle(bundle).catch((error: unknown) => errorMessage(error));
    if (typeof plugin === 'string') return fail([plugin], checked);
    const diagnostics = clipLines(diagnosticLines(plugin.diagnostics));
    const mismatch = bundleErrors(plugin, source);
    if (mismatch.length) return fail(mismatch, { ...checked, diagnostics });

    const published = write ? await publish(root, bundle) : null;
    if (published && !published.ok) return fail(published.errors, { ...checked, diagnostics });
    return {
      ok: true,
      ran: run.ran,
      project,
      ...checked,
      errors: [],
      diagnostics,
      notes: clipLines([...given, ...unusedSurfaces(plugin, source)]),
      review: reviewOf(plugin),
      ...(published ? { output: published.value } : {}),
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
