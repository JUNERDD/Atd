import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { TypecheckResult } from '@atd/app-kit/node';
import { errorMessage, type GrantScope } from '@atd/agent-contracts';
import {
  currentScope,
  reviewStatus,
  type NormalizedPlugin,
  type PluginDiagnostic,
} from '@atd/plugin-kit';
import type { Logger } from '../../logging.js';
import { PluginHost } from '../host.js';
import {
  assembleBundle,
  bundleErrors,
  readBundle,
  stageSource,
  type StagedSource,
} from './bundle.js';
import { buildDetail, buildTitle, pluginDisplayName } from './gate-text.js';
import { assertPublishable } from './guards.js';
import { followAgentPlugin } from './logs.js';
import {
  authoringWorkDir,
  sweepStaleBuilds,
  writeBuildRecord,
  type BuildRecord,
} from './results.js';
import { acceptAgentBuild, bundleScope } from './review.js';

/**
 * `plugin build` (C40 §1, §4): stage the task's plugin source, build its code, assemble the
 * bundle in `<dataDir>/plugins/.work/build-*`, show the user what it declares, publish it as the
 * plugin's next revision and apply the review policy (review.ts). Nothing is published when the
 * source is refused, the build fails or the bundle disagrees with its manifest; type errors never
 * block. The plugin's last build is recorded for `plugin diagnostics` once its id is known.
 */

/** Type errors the answer lists; the record keeps up to `RECORD_TYPE_ERRORS`. */
const ANSWER_TYPE_ERRORS = 20;
const RECORD_TYPE_ERRORS = 50;
/** Bounds of the record's lines (results.ts). */
const LINE_CHARS = 4000;
const RECORD_LINES = 200;
const LOG_CHARS = 16000;

export interface BuildContext {
  dataDir: string;
  taskId: string;
  log: Logger;
  /** The approval gate of the publish; throws when the user declines. */
  gate(request: {
    scope: GrantScope;
    title: string;
    detail: string;
    askAlways: boolean;
  }): Promise<unknown>;
}

export interface BuildRequest {
  /** The source folder, absolute and inside the task folder. */
  folder: string;
  /** The same folder relative to the task folder, as the confirm shows it. */
  dir: string;
  summary: string;
}

/** The answer of a published build. */
export interface BuildReport {
  pluginId: string;
  name: string;
  revision: string;
  created: boolean;
  enabled: boolean;
  reviewed: boolean;
  typecheck?: { ok: boolean; errorCount: number; errors: string[] };
  diagnostics: string[];
  notes: string[];
}

function lines(values: readonly string[], max = RECORD_LINES): string[] {
  return values.slice(0, max).map((line) => line.slice(0, LINE_CHARS));
}

function typeErrors(result: TypecheckResult): string[] {
  return result.diagnostics.map(
    (item) => `${item.file}:${item.line}:${item.column} ${item.code} ${item.message}`,
  );
}

function diagnosticLines(diagnostics: readonly PluginDiagnostic[]): string[] {
  return diagnostics.map(
    (item) => `${item.level} ${item.code}${item.path ? ` ${item.path}` : ''}: ${item.message}`,
  );
}

function typecheckRecord(result: TypecheckResult): NonNullable<BuildRecord['typecheck']> {
  return {
    ok: result.ok,
    errorCount: result.errorCount,
    ...(result.failure ? { failure: result.failure.slice(0, LINE_CHARS) } : {}),
    diagnostics: lines(typeErrors(result), RECORD_TYPE_ERRORS),
  };
}

/** Surfaces the build made that no surface of the manifest shows: a likely typo, reported. */
function unusedSurfaces(plugin: NormalizedPlugin, source: StagedSource): string[] {
  const documents = new Set(
    plugin.components.flatMap((component) =>
      component.kind === 'surface' ? [component.document] : [],
    ),
  );
  return (source.code?.surfaces ?? [])
    .filter((name) => !documents.has(`surfaces/${name}/index.html`))
    .map((name) => `surfaces/${name} was built, but no surface in plugin.json uses it.`);
}

/** Runs one build; throws with every reason when it publishes nothing. */
export async function buildFromTask(
  ctx: BuildContext,
  request: BuildRequest,
): Promise<BuildReport> {
  const host = await PluginHost.for(ctx.dataDir, ctx.log);
  await sweepStaleBuilds(ctx.dataDir).catch((error: unknown) =>
    ctx.log.warn('Old plugin build folders were not removed.', { error: errorMessage(error) }),
  );
  const work = authoringWorkDir(ctx.dataDir, `build-${randomUUID()}`);
  await mkdir(work, { recursive: true });
  try {
    const staged = await stageSource(request.folder, path.join(work, 'staging'));
    if (!staged.ok) throw refusal(staged.errors);
    const source = staged.value;
    // Before the build: the id names the record of a failed build, and the guards run early.
    const id = (await readBundle(source.dir)).manifest.name;
    const existing = (await host.installer.get(id)) ?? undefined;
    assertPublishable(existing, id);
    const base = { at: new Date().toISOString(), taskId: ctx.taskId, summary: request.summary };
    const refuse = async (errors: string[], extra: Partial<BuildRecord> = {}): Promise<never> => {
      await writeBuildRecord(ctx.dataDir, id, {
        ...base,
        published: false,
        errors: lines(errors),
        ...extra,
      });
      throw refusal(errors, extra.log !== undefined ? id : undefined);
    };

    const assembled = await assembleBundle(source, work);
    if (!assembled.ok)
      return await refuse(
        assembled.errors,
        assembled.log ? { log: assembled.log.slice(-LOG_CHARS) } : {},
      );
    const { bundle, typecheck } = assembled.value;
    const checked = typecheck ? { typecheck: typecheckRecord(typecheck) } : {};
    const plugin = await readBundle(bundle).catch((error: unknown) =>
      refuse([errorMessage(error)], checked),
    );
    const mismatch = bundleErrors(plugin, source);
    const manifest = lines(diagnosticLines(plugin.diagnostics));
    if (mismatch.length) return await refuse(mismatch, { ...checked, manifest });

    const scope = bundleScope(plugin);
    const state = await host.installer.readState();
    const stored = Object.hasOwn(state.reviews, id) ? state.reviews[id] : undefined;
    const review = acceptAgentBuild(scope, stored, existing !== undefined);
    const name = pluginDisplayName(plugin);
    await ctx.gate({
      scope: { tool: 'pluginBuild', pluginId: id, pluginName: name },
      title: buildTitle(name, existing, ctx.taskId),
      detail: buildDetail({
        plugin,
        scope,
        dir: request.dir,
        summary: request.summary,
        reviewLine: review.line,
      }),
      askAlways: review.askAlways,
    });

    // Heard from its first line: publishing may start the runtime at once.
    const unfollow = followAgentPlugin(ctx.dataDir, id, ctx.taskId);
    const installed = await host
      .publishAgentPlugin({ dir: bundle, taskId: ctx.taskId })
      .catch((error: unknown) => {
        if (!existing) unfollow();
        return refuse([errorMessage(error)], { ...checked, manifest });
      });
    const policy = await review.afterPublish(host, installed);
    const after = await host.installer.readState();
    const enabled = !after.disabled.includes(id);
    const reviewed =
      reviewStatus(
        currentScope(installed.plugin, installed.fingerprint),
        Object.hasOwn(after.reviews, id) ? after.reviews[id] : undefined,
      ).state === 'reviewed';
    const notes = [
      ...(typecheck?.failure
        ? [`The type check did not run to completion: ${typecheck.failure}`]
        : []),
      ...unusedSurfaces(plugin, source),
      // A build within the accepted review leaves the switch alone; the user turned it off.
      ...(policy.length || enabled
        ? policy
        : ['The plugin is off; the user turns it on in Settings › Extensions.']),
    ];
    await writeBuildRecord(ctx.dataDir, id, {
      ...base,
      published: true,
      revision: installed.revision,
      ...checked,
      manifest,
      notes: lines(notes),
    });
    return {
      pluginId: id,
      name,
      revision: installed.revision,
      created: !existing,
      enabled,
      reviewed,
      ...(typecheck
        ? {
            typecheck: {
              ok: typecheck.ok,
              errorCount: typecheck.errorCount,
              errors: typeErrors(typecheck).slice(0, ANSWER_TYPE_ERRORS),
            },
          }
        : {}),
      diagnostics: manifest,
      notes,
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** The error a build that published nothing throws; `logOf` names a plugin whose record has a log. */
function refusal(errors: readonly string[], logOf?: string): Error {
  const log = logOf
    ? `\n\`plugin diagnostics {pluginId: "${logOf}"}\` shows the builder's log.`
    : '';
  return new Error(`The build published nothing:\n- ${errors.join('\n- ')}${log}`);
}
