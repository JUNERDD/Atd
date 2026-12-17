import path from 'node:path';
import {
  errorMessage,
  isPluginDispatchRun,
  type RunReference,
  type RunStatus,
  type ServiceBlock,
  type TaskRun,
} from '@atd/agent-contracts';
import { AuditWriter } from './audit.js';
import { authorizeSpokenPrompt, runSpokenPlugin } from './commands/spoken-plugin.js';
import { AuthRequired } from './credentials.js';
import type { RunFolders } from './folders/material.js';
import type { LiveState } from './live-state.js';
import type { RunAttachment, SessionFactoryDeps } from './pi-session.js';
import { fireRunEnd } from './plugins/hooks/run-end.js';
import { withInferencePurpose } from './providers/chatgpt-usage.js';
import { inferenceError } from './providers/inference-result.js';
import { releaseRunSelections } from './run-freeze.js';
import { keptMaterial, type RunMaterial } from './run-material.js';
import {
  finishRunPreparation,
  promptWithPreparation,
  recordPreparationQueue,
  timePreparation,
  withRunPreparation,
} from './run-preparation-timing.js';
import { runPromptOptions, runPromptText } from './run-prompt.js';
import type { LiveSlot } from './session-release.js';
import { rebindSubagentsForRun } from './subagents/index.js';
import type { RunnerContext } from './task-runner.js';
import { lastAssistant } from './task-view.js';
import type { RunAcceptance } from './tasks/accept-run.js';
import { startHeldRun } from './tasks/held-queue.js';
import { runAnswer } from './tasks/run-status.js';
import { isBackgroundOrigin } from './tasks/submit-options.js';
import type { TaskQueue } from './tasks/task-queue.js';

export interface RunExecutionHost {
  ctx: RunnerContext;
  acceptance: RunAcceptance;
  taskId: string;
  slot: LiveSlot;
  session: SessionFactoryDeps;
  pending: TaskQueue;
  getMaterial: () => RunMaterial;
  setMaterial: (material: RunMaterial) => void;
  beginRun: (runId: string, audit: AuditWriter) => AbortSignal;
  flushAudit: () => Promise<void>;
  isStopping: (runId: string) => boolean;
  setStatus: (runId: string, status: RunStatus, error: string, answer?: string) => Promise<void>;
}

/**
 * Wraps one run's execution in spoken-call turn registration and `TaskQueue` call-hook wiring
 * when `run.voice?.kind === 'call'`; passes non-call runs straight through.
 */
async function withSpokenRun<T>(
  scope: {
    ctx: RunnerContext;
    acceptance: RunAcceptance;
    taskId: string;
    run: TaskRun;
    pending: TaskQueue;
    blocks: () => readonly ServiceBlock[];
    rootReferences: () => readonly RunReference[];
  },
  action: () => Promise<T>,
): Promise<T> {
  const { ctx, acceptance, taskId, run, pending, blocks, rootReferences } = scope;
  if (run.voice?.kind !== 'call') return action();
  const execution = ctx.spoken.enter({
    paths: ctx.paths,
    ledger: ctx.ledger,
    acceptance,
    taskId,
    run,
    blocks,
    rootReferences,
  });
  pending.openCall(run.id, (delivered) => execution?.revise(delivered));
  try {
    return await action();
  } finally {
    await pending.closeCall();
    ctx.spoken.leave(run.id);
  }
}

/**
 * Transitions an unstopped, error-free run before its status settles to `completed`: closes any
 * live call queue hook, hands off multi-step spoken command plans, and starts any held follow-up.
 */
async function completeRunTurn(
  ctx: RunnerContext,
  acceptance: RunAcceptance,
  pending: TaskQueue,
  taskId: string,
  run: TaskRun,
): Promise<void> {
  if (run.voice?.kind === 'call') {
    await pending.closeCall();
    await ctx.ledger.pendingWrites();
    if (ctx.ledger.run(taskId, run.id).status !== 'running') return;
    await ctx.spoken.execution(run.id)?.finish();
    if (ctx.ledger.task(taskId).runs.at(-1)?.id !== run.id) return;
  }
  await startHeldRun(pending.held, taskId, run.id, acceptance, ctx.log);
}

/** A dispatch run owns the same transcript and approvals but never makes a model request. */
export async function executeRunAction(
  deps: SessionFactoryDeps,
  live: LiveState,
  run: TaskRun,
  attachments: RunAttachment[],
  signal: AbortSignal,
): Promise<string> {
  if (isPluginDispatchRun(run)) {
    finishRunPreparation('no_turn');
    await runSpokenPlugin(deps, live, run, signal);
    return '';
  }
  if (run.voiceStep || run.voiceContinuation) await authorizeSpokenPrompt(deps, live, run, signal);
  signal.throwIfAborted();
  // Nothing in the text expands: skill markers reach the model as written.
  await promptWithPreparation(live.session, () =>
    live.session.prompt(runPromptText(run), runPromptOptions(attachments)),
  );
  const last = lastAssistant(live.manager.getBranch());
  return last ? (inferenceError(last) ?? '') : '';
}

/** Executes one accepted run to a terminal ledger state, including spoken-call turn lifecycle. */
export async function executeTaskRun(
  host: RunExecutionHost,
  run: TaskRun,
  attachments: RunAttachment[],
  folders: RunFolders,
): Promise<void> {
  const { ctx, acceptance, taskId, slot, session, pending } = host;
  const task = ctx.ledger.task(taskId);
  // Older queued app runs have only their task origin. Only the first run came from the app
  // or plugin; subsequent user messages must not inherit that background purpose.
  const background =
    run.snapshot.background ??
    (run.snapshot.trigger !== undefined ||
      (isBackgroundOrigin(task.origin) && task.runs[0]?.id === run.id));
  return withSpokenRun(
    {
      ctx,
      acceptance,
      taskId,
      run,
      pending,
      blocks: () => slot.live?.transcript.snapshot().blocks ?? [],
      rootReferences: () => host.getMaterial().stagedReferences,
    },
    () =>
      withInferencePurpose(background, () =>
        withRunPreparation(taskId, run.id, session.audit, async () => {
          const startedAt = Date.now();
          const audit = new AuditWriter(path.join(ctx.paths.auditDir, `${run.id}.jsonl`), ctx.log);
          const signal = host.beginRun(run.id, audit);
          // A lite run or a host-dispatched plugin cannot deliver Pi's queue.
          const hold = run.snapshot.lite || isPluginDispatchRun(run);
          if (hold) pending.held.start();
          recordPreparationQueue(run.createdAt);
          try {
            await timePreparation('running_status', () => host.setStatus(run.id, 'running', ''));
            // Load the session and tool graph only for an executing run; failures settle below.
            const { openRunSession, prepareRun } = await timePreparation(
              'session_modules',
              () => import('./run-prepare.js'),
            );
            if (host.isStopping(run.id)) {
              await host.setStatus(run.id, 'stopped', '');
              return;
            }
            if (!run.snapshot.lite) ctx.runtimes.onRun(run.id);
            const prepared = await timePreparation('prepare_run', () =>
              prepareRun(session, run, attachments, folders),
            );
            if (prepared.blocked !== null) {
              await host.setStatus(run.id, 'failed', prepared.blocked);
              return;
            }
            host.setMaterial(prepared.material);
            const live = await openRunSession(
              { session, slot, stopped: () => signal.aborted },
              run,
              prepared.agents,
            );
            if (!hold) await pending.held.handOver(live);
            rebindSubagentsForRun(taskId, run);
            const error = await executeRunAction(session, live, run, attachments, signal);
            if (!error && !host.isStopping(run.id))
              await completeRunTurn(ctx, acceptance, pending, taskId, run);
            if (host.isStopping(run.id)) await host.setStatus(run.id, 'stopped', '');
            else if (error) await host.setStatus(run.id, 'failed', error);
            else {
              const answer = runAnswer(run, live.transcript.snapshot().blocks);
              await host.setStatus(run.id, 'completed', '', answer);
            }
          } catch (error) {
            if (error instanceof AuthRequired) {
              await host.setStatus(run.id, 'failed', `auth_required: ${error.message}`);
              return;
            }
            const state = ctx.ledger.run(taskId, run.id).status;
            if (host.isStopping(run.id)) await host.setStatus(run.id, 'stopped', '');
            else if (state !== 'cancelled' && state !== 'interrupted')
              await host.setStatus(run.id, 'failed', errorMessage(error));
          } finally {
            finishRunPreparation(host.isStopping(run.id) ? 'stopped' : 'error');
            // Before its runtimes are let go below; it never delays the run's end.
            fireRunEnd(session, run, slot.live, startedAt);
            host.setMaterial(keptMaterial(host.getMaterial()));
            // A lite run froze nothing (run-prepare.ts).
            if (!run.snapshot.lite) await releaseRunSelections(session, run.id);
            ctx.runtimes.endRun(run.id);
            // Release per-run host state on normal exit; aborted runs already notified via `abort`.
            if (!signal.aborted)
              await ctx.computer.cancelRun(taskId, run.id, 'finished').catch(() => undefined);
            await host.flushAudit();
          }
        }),
      ),
  );
}
