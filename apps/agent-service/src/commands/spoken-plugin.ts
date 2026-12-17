import {
  parse,
  PluginCommandApprovalSchema,
  PluginTransferApprovalSchema,
  SPOKEN_AGENT_NAME,
  type SpokenCommandStep,
  type TaskRun,
} from '@atd/agent-contracts';
import { createGate, CONFIRM_DETAIL_CHARS } from '../harness/gate.js';
import { scanContent } from '../memory/scanner.js';
import type { LiveState } from '../live-state.js';
import type { SessionFactoryDeps } from '../pi-session.js';
import { effectiveTaskTier } from '../tasks/tier.js';
import { isUnattendedRun } from '../unattended.js';
import { runPluginHandler } from './plugin-dispatch.js';
import { currentSpokenCommand } from './spoken-catalog.js';
import { PLUGIN_STEP, PLUGIN_RESULT } from './spoken-receipt.js';

/** No implicit JSON serialization, tool-message interpretation or success inferred from plugin prose. */
function returnedText(value: unknown): string | undefined {
  if (value === undefined || value === null) return;
  const answer =
    typeof value === 'object' && 'text' in value && Object.keys(value).length === 1
      ? value.text
      : value;
  if (typeof answer !== 'string' || answer.length > 100000)
    throw new Error(
      'The plugin returned an unsupported result. Check its state before continuing.',
    );
  if (scanContent(answer))
    throw new Error('The plugin result cannot be shared safely. No further steps were started.');
  return answer.trim() ? answer : undefined;
}

async function approve(
  deps: SessionFactoryDeps,
  live: LiveState,
  run: TaskRun,
  voiceApproval: 'pluginCommand' | 'pluginTransfer',
  detail: string,
  signal: AbortSignal,
) {
  const { taskId, ctx } = deps;
  if (
    (!run.voiceStep && !run.voiceContinuation) ||
    run.voice?.kind !== 'call' ||
    !run.snapshot.fromCommand
  )
    throw new Error('Missing plugin command binding.');
  const gate = createGate({
    taskId,
    runId: deps.currentRunId,
    executionId: deps.executionId,
    tier: effectiveTaskTier(ctx.ledger, taskId, ctx.tier),
    grants: deps.grants,
    sessions: live.manager,
    confirms: ctx.confirms,
    callReviews: ctx.callReviews,
    review: deps.review,
    unattended: () => isUnattendedRun(ctx.ledger, taskId, run.id),
    audit: deps.audit,
    setStatus: (status) => deps.setStatus(run.id, status),
  });
  if (detail.length > CONFIRM_DETAIL_CHARS)
    throw new Error(
      'The complete plugin input cannot be shown for approval. Choose a shorter input.',
    );
  try {
    await gate({
      scope: { tool: 'command' },
      toolCallId: run.operationId,
      askAlways: true,
      voiceApproval,
      title:
        voiceApproval === 'pluginCommand' ? 'Run plugin command' : 'Share plugin result with model',
      detail,
      declinedMessage: 'The request was declined. No further steps were started.',
      signal,
    });
  } finally {
    await ctx.ledger.pendingWrites();
  }
}

/** Follow only explicit text dependencies. An independent step that reuses the
 * original request has no dependency on a prior command merely because it ran first. */
function textSources({ ctx, taskId }: SessionFactoryDeps, step: SpokenCommandStep) {
  const sources: SpokenCommandStep[] = [];
  let current = step;
  while (current.source !== 'none' && current.source !== 'utterance') {
    const source = ctx.ledger.run(taskId, current.sourceRunId);
    const prior = source.voiceStep;
    if (current.source === 'previous') {
      if (!prior || prior.planId !== step.planId || prior.index + 1 !== current.index)
        throw new Error('The previous command is no longer available.');
    } else if (!prior?.plugin) break;
    if (
      source.status !== 'completed' ||
      (prior.plugin && prior.plugin.dispatch !== 'prompt' && prior.receipt !== 'text')
    )
      throw new Error('The command did not return a usable text result.');
    sources.push(prior);
    // A named result in an earlier turn is a completed artifact, outside this plan.
    if (current.source !== 'previous') break;
    current = prior;
  }
  return sources;
}

/**
 * Plugin return values live in local transcript entries. Before including one in a prompt,
 * let the person see what the template resolved to and exactly which model will receive it.
 * The earlier approval covered the handler, when the result did not exist yet.
 */
export async function authorizeSpokenPrompt(
  deps: SessionFactoryDeps,
  live: LiveState,
  run: TaskRun,
  signal: AbortSignal,
) {
  const step = run.voiceStep ?? run.voiceContinuation;
  if (!step) return;
  const { ledger, paths } = deps.ctx;
  const source = ledger.run(deps.taskId, step.sourceRunId);
  const origin = source.voiceStep;
  const binding = run.voiceStep ?? origin;
  if (
    !binding ||
    (run.voiceContinuation &&
      (run.voiceStep ||
        !origin?.continueWithAgent ||
        origin.planId !== step.planId ||
        origin.index + 1 !== step.index ||
        run.voice?.expectedRunId !== source.id ||
        source.status !== 'completed'))
  )
    throw new Error('The original command result is no longer available.');
  const share = origin?.plugin && (origin.plugin.dispatch === 'runtime' || run.voiceContinuation);
  if (
    share &&
    (source.status !== 'completed' ||
      (origin.plugin?.dispatch === 'runtime' && origin.receipt !== 'text'))
  )
    throw new Error('The selected plugin result is no longer available.');
  const verify = async () => {
    await currentSpokenCommand(paths.root, binding, textSources(deps, binding));
    signal.throwIfAborted();
    const active = ledger.task(deps.taskId).runs.at(-1);
    if (active?.id !== run.id || active.status !== 'running')
      throw new Error('This command has expired.');
  };
  await verify();
  if (!share || !origin?.plugin) return;
  const { model, input } = run.snapshot;
  await approve(
    deps,
    live,
    run,
    'pluginTransfer',
    JSON.stringify(
      parse(PluginTransferApprovalSchema, {
        command: run.voiceStep?.name ?? SPOKEN_AGENT_NAME,
        step: step.index + 1,
        source: origin.name,
        plugin: origin.plugin.pluginId,
        revision: origin.plugin.revision,
        provider: model.provider,
        model: model.modelId,
        ...(URL.canParse(model.baseUrl) ? { host: new URL(model.baseUrl).host } : {}),
        text: input.text,
        files: input.files.map((f) => f.name),
      }),
    ),
    signal,
  );
  await verify();
}

/** Runs inside the accepted child step. Only the handler or original renderer can answer it. */
export async function runSpokenPlugin(
  deps: SessionFactoryDeps,
  live: LiveState,
  run: TaskRun,
  signal: AbortSignal,
) {
  const { ctx, taskId } = deps;
  const step = run.voiceStep;
  const plugin = step?.plugin;
  if (!step || !plugin || plugin.dispatch === 'prompt')
    throw new Error('This run is not a plugin action.');
  const { input } = run.snapshot;
  const dataDir = ctx.paths.root;
  const verify = async () => {
    const command = await currentSpokenCommand(dataDir, step, textSources(deps, step));
    signal.throwIfAborted();
    const latest = ctx.ledger.task(taskId).runs.at(-1);
    if (!command || latest?.id !== run.id || latest.status !== 'running')
      throw new Error('The plugin request has expired.');
    return command;
  };
  live.manager.appendCustomEntry(PLUGIN_STEP, {
    runId: run.id,
    name: step.name,
    text: input.text,
    at: Date.now(),
  });
  live.transcript.reproject(false);
  await verify();
  await approve(
    deps,
    live,
    run,
    'pluginCommand',
    JSON.stringify(
      parse(PluginCommandApprovalSchema, {
        command: step.name,
        plugin: plugin.pluginId,
        step: step.index + 1,
        dispatch: plugin.dispatch,
        destination: plugin.destination,
        revision: plugin.revision,
        ...(plugin.forwardsTo ? { forwardsTo: plugin.forwardsTo } : {}),
        text: run.snapshot.input.text,
        arguments: run.snapshot.input.arguments,
      }),
    ),
    signal,
  );
  const mapped = await verify();
  const revalidate = async () => {
    await verify();
  };
  let receipt: NonNullable<SpokenCommandStep['receipt']>;
  if (plugin.dispatch === 'runtime') {
    const result = await runPluginHandler(dataDir, mapped, input, undefined, {
      revision: plugin.revision,
      revalidate,
      signal,
    });
    await verify();
    const text = returnedText(result);
    if (text) {
      live.manager.appendCustomEntry(PLUGIN_RESULT, { runId: run.id, text, at: Date.now() });
      live.transcript.reproject(false);
    }
    receipt = text ? 'text' : 'returned';
  } else {
    await ctx.spoken.navigations.show(
      deps,
      {
        operationId: run.operationId,
        commandId: step.commandId,
        revision: step.revision,
        pluginId: plugin.pluginId,
        pluginRevision: plugin.revision,
        dispatch: plugin.dispatch,
        destination: plugin.destination,
        text: input.text,
      },
      revalidate,
      signal,
    );
    await verify();
    receipt = 'shown';
  }
  await ctx.ledger.change((data) => {
    const current = data.tasks.find((t) => t.id === taskId)?.runs.at(-1);
    if (current?.id !== run.id || current.status !== 'running' || !current.voiceStep)
      throw new Error('The plugin run is no longer active.');
    delete current.voiceOpen;
    current.voiceStep.receipt = receipt;
  });
  deps.audit({
    taskId,
    runId: run.id,
    operationId: run.operationId,
    receipt,
    pluginId: plugin.pluginId,
  });
}
