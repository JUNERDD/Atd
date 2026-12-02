import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  buildApp,
  prepareStaging,
  typecheckApp,
  type DependencyTree,
  type StagedApp,
  type TypecheckResult,
} from '@atd/app-kit/node';
import {
  APP_ICON_MAX_BYTES,
  AppManifestSchema,
  errorMessage,
  parse,
  type AppManifest,
  type AppTypecheck,
  type AppVersion,
} from '@atd/agent-contracts';
import {
  dependencyReport,
  prepareAppDependencies,
  recordDeps,
  type DependencyReport,
} from './dependencies.js';
import type { AppDiagnostics, DiagnosticInput } from './diagnostics.js';
import type { AppDirectory, AppEntry } from './directory.js';
import { buildFailed } from './errors.js';
import type { AppPaths } from './paths.js';
import { recordLegacyBuild } from './publish-legacy.js';
import { recordPluginBuild, type PluginPublishDeps } from './publish-plugin.js';
import type { AppStore } from './store.js';
import { versionDraft } from './versions.js';

/** Typecheck errors written to diagnostics per build (the result lists up to 200). */
const TYPECHECK_DIAGNOSTICS = 50;
/** Marker files the builder writes into the staging roots; never part of the source snapshot. */
const BUILD_MARKERS = ['package.json', 'pnpm-workspace.yaml'];

export interface PublishRequest {
  taskId: string;
  runId?: string;
  /** The source directory, relative to the task output (`app` by default). */
  dir: string;
  summary: string;
}

/** A build that succeeded, ready to publish: its validated manifest and its assembled files. */
export interface Built {
  manifest: AppManifest;
  typecheck: AppTypecheck;
  /** The assembled build directory, which the publish consumes. */
  draft: string;
  /** The build has a backend, the only thing that reports widget declarations. */
  hasServer: boolean;
}

/** What publishing a build recorded. */
export interface RecordedBuild {
  app: { id: string; name: string };
  version: AppVersion;
  /** The build replaced the files of the version an earlier build of its run published. */
  updated: boolean;
}

export interface PublishResult extends RecordedBuild {
  created: boolean;
  typecheck: TypecheckResult;
  /** Non-fatal notes for the agent (an icon left out, a typecheck that did not run). */
  notes: string[];
  hasServer: boolean;
  /** The app's npm packages; absent when its manifest declares none. */
  dependencies?: DependencyReport;
}

export interface PublishDeps extends PluginPublishDeps {
  paths: AppPaths;
  directory: AppDirectory;
  /** The legacy records, which an app that has not migrated keeps publishing to. */
  store: AppStore;
  diagnostics: AppDiagnostics;
}

/**
 * The `app.build` pipeline (plan "构建与发布"): stage the task's source (app-kit refuses
 * anything that could steer the toolchain), validate `atd-app.json`, prepare the tree of the npm
 * packages it declares (dependencies.ts), then typecheck and build in parallel, each in its own
 * sandbox, in a scratch directory under `apps/.work`. A refused or failed build publishes nothing
 * and throws `app_build_failed` with every error. A build that succeeded publishes the built
 * `web/` and `server/`, the source snapshot, the icon and the dependency files (`deps/`) as the
 * app's next build revision: the run's first build as the next version, its later builds in
 * place of that version. The first build of a task creates its app. Type errors never block.
 *
 * Where it publishes follows the app (C38 §8): a new app and a migrated one as a plugin revision
 * (publish-plugin.ts); an app that has not migrated yet stays a legacy app and publishes a legacy
 * version (publish-legacy.ts), which the next start's migration moves with the rest.
 */
export async function publishFromTask(
  deps: PublishDeps,
  request: PublishRequest,
): Promise<PublishResult> {
  const output = deps.paths.taskOutput(request.taskId);
  const source = path.resolve(output, request.dir);
  if (path.isAbsolute(request.dir) || !source.startsWith(output + path.sep))
    throw buildFailed(`"${request.dir}" must be a folder inside the task folder.`);
  const existing = deps.directory.bySourceTask(request.taskId);
  const work = path.join(deps.paths.workDir, `build-${randomUUID()}`);
  await mkdir(work, { recursive: true });
  try {
    const staged = await prepareStaging(source, path.join(work, 'staging'));
    if (!staged.ok)
      return await refuse(
        deps,
        existing,
        staged.errors.map((error) => error.message),
      );
    const manifest = await readManifest(staged.app).catch((error: unknown) =>
      refuse(deps, existing, [`atd-app.json: ${errorMessage(error)}`]),
    );
    const previous = existing ? await deps.directory.buildDir(existing) : null;
    const prepared = await prepareAppDependencies(
      deps.paths,
      previous,
      manifest,
      path.join(work, 'deps'),
    );
    if (!prepared.ok) {
      const details = prepared.errors.flatMap((error) => (error.detail ? [error.detail] : []));
      return await refuse(deps, existing, prepared.errors.map(errorText), details.join('\n\n'));
    }
    try {
      const { tree } = prepared;
      const out = path.join(work, 'out');
      const [typecheck, built] = await Promise.all([
        typecheckApp({ app: staged.app, workDir: path.join(work, 'typecheck'), deps: tree }),
        buildApp({ app: staged.app, outDir: out, workDir: path.join(work, 'build'), deps: tree }),
      ]);
      if (!built.ok) return await refuse(deps, existing, built.errors.map(errorText), built.log);
      const notes: string[] = [];
      if (typecheck.failure)
        notes.push(`The type check did not run to completion: ${typecheck.failure}`);
      // A legacy version is assembled beside its versions, so publishing it is one rename.
      const draft =
        existing?.kind === 'legacy'
          ? await versionDraft(deps.paths, existing.app.id)
          : path.join(work, 'draft');
      await assemble(draft, staged.app, { out, tree }, notes);
      const { hasServer } = staged.app;
      const ready: Built = {
        manifest,
        typecheck: { ok: typecheck.ok, errorCount: typecheck.errorCount },
        draft,
        hasServer,
      };
      const recorded =
        existing?.kind === 'legacy'
          ? await recordLegacyBuild(deps, request, existing.app, ready)
          : await recordPluginBuild(deps, request, existing?.app, ready);
      const { id } = recorded.app;
      await deps.diagnostics.append(id, typecheckDiagnostics(typecheck, recorded.version.n));
      const result = { ...recorded, created: !existing, typecheck, notes, hasServer };
      const dependencies =
        tree &&
        dependencyReport(tree, manifest.dependencies ?? {}, built.depsUsed, prepared.durationMs);
      return dependencies ? { ...result, dependencies } : result;
    } finally {
      prepared.release();
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function readManifest(app: StagedApp): Promise<AppManifest> {
  const text = await readFile(path.join(app.dir, 'atd-app.json'), 'utf8');
  return parse(AppManifestSchema, JSON.parse(text));
}

/** A build or dependency error as the agent reads it: `file: message (code)`. */
function errorText(error: { code: string; message: string; file?: string }): string {
  return `${error.file ? `${error.file}: ` : ''}${error.message} (${error.code})`;
}

/** Records a refused build in the app's diagnostics (when it has an app) and throws. */
async function refuse(
  deps: PublishDeps,
  existing: AppEntry | undefined,
  errors: string[],
  log?: string,
): Promise<never> {
  if (existing) {
    const entries: DiagnosticInput[] = errors.slice(0, 20).map((message) => ({
      source: 'build',
      level: 'error',
      version: null,
      message,
      ...(log ? { detail: log.slice(-16000) } : {}),
    }));
    await deps.diagnostics.append(existing.app.id, entries);
  }
  throw buildFailed(`The build published nothing:\n- ${errors.join('\n- ')}`);
}

/**
 * Lays out a build in `draft`: built `web/` (and `server/`), the source snapshot without the
 * builder's marker files, the icon, and `deps/` for an app with packages.
 */
async function assemble(
  draft: string,
  app: StagedApp,
  { out, tree }: { out: string; tree: DependencyTree | null },
  notes: string[],
): Promise<void> {
  await mkdir(draft, { recursive: true });
  await rename(path.join(out, 'web'), path.join(draft, 'web'));
  if (app.hasServer) await rename(path.join(out, 'server'), path.join(draft, 'server'));
  await cp(app.dir, path.join(draft, 'source'), {
    recursive: true,
    filter: (file) => {
      const relative = path.relative(app.dir, file);
      return !BUILD_MARKERS.some((marker) => relative === marker || relative === `web/${marker}`);
    },
  });
  const icon = path.join(app.dir, 'icon.svg');
  const size = (await stat(icon).catch(() => null))?.size;
  if (size === undefined) notes.push('The app has no icon.svg; it shows a default icon.');
  else if (size > APP_ICON_MAX_BYTES)
    notes.push('icon.svg is larger than 256 KiB and was left out.');
  else await cp(icon, path.join(draft, 'icon.svg'));
  if (tree) await recordDeps(draft, tree);
}

function typecheckDiagnostics(result: TypecheckResult, version: number): DiagnosticInput[] {
  const entries: DiagnosticInput[] = result.diagnostics
    .slice(0, TYPECHECK_DIAGNOSTICS)
    .map((item) => ({
      source: 'typecheck',
      level: 'error',
      version,
      message: `${item.file}:${item.line}:${item.column} ${item.code} ${item.message}`,
    }));
  if (result.failure)
    entries.push({ source: 'typecheck', level: 'warning', version, message: result.failure });
  return entries;
}
