import {
  canonicalJson,
  DEFAULT_RUN_TOOLS,
  isCaptureInput,
  resolveAliasDefaults,
  type AgentTask,
  type ModelSelection,
  type RunComputer,
  type RunSnapshot,
  type ServiceBlock,
  type SubmitTaskRequest,
  type TaskRun,
} from '@atd/agent-contracts';
import type { ConnectionStore } from '../credentials/connections.js';
import type { RunnerContext, TaskRunner } from '../task-runner.js';
import { taskView } from '../task-view.js';
import { CONTEXT_BUDGET, runInputSize } from './run-budget.js';
import {
  loadRunCatalog,
  resolveRunModel,
  resolveRunThinkingLevel,
  selectRunDefaults,
  selectRunModel,
  type RunCatalog,
} from './run-selection.js';
import { submissionDefaults } from './spoken-acceptance.js';
import { isBackgroundOrigin, type InternalSubmitOptions } from './submit-options.js';

/**
 * Loads the catalog facts of the model `freezeRunSnapshot` selects for the request, before
 * acceptance so the freeze stays synchronous. `last` is the task's last run, as the freeze reads it.
 */
export function loadSubmitCatalog(
  connections: ConnectionStore,
  request: SubmitTaskRequest,
  last: TaskRun | undefined,
): Promise<RunCatalog> {
  return loadRunCatalog(connections, submitModelSelection(connections, request, last));
}

/**
 * The model selection a submit freezes: the requested model, else the model of the task's last run,
 * so a follow-up stays on the model the panel's picker shows; undefined means the default. A
 * command's fixed model arrives as the requested one, since submit does not know the command.
 */
function submitModelSelection(
  connections: ConnectionStore,
  request: SubmitTaskRequest,
  last: TaskRun | undefined,
): ModelSelection | undefined {
  return selectRunModel(connections, {
    requested: request.model ?? null,
    last: last?.snapshot.model ?? null,
  });
}

/**
 * Freezes an accepted request into its run snapshot. The model, tools and memory come from the
 * request, else carry over from the task's last run (a command that turned memory off keeps it off
 * for the task's follow-ups), else the defaults. The context window freezes like the thinking
 * level: later tier changes never reach an accepted run. A snapshot over the context budget is
 * refused. `task` is the task the run joins, null for a new one, and `onBranch` its user messages
 * as `branchUserEntries` read them. `internal` carries what only service code sets: the `trigger`
 * that names the automation that started the run, the hidden `instructions` it is told, and
 * whether it runs `lite`. None of them carries over to a follow-up. Background inference is
 * derived from this submission's service-owned source, never the task's earlier runs. Computer use
 * is frozen by `runComputer`; a run with it never runs `lite`, whose session has no tools.
 */
export function freezeRunSnapshot(
  request: SubmitTaskRequest,
  connections: ConnectionStore,
  catalog: RunCatalog,
  task: AgentTask | null,
  onBranch: BranchUserEntries | null,
  internal: InternalSubmitOptions = {},
): RunSnapshot {
  const { trigger, instructions = '', lite, captureOutput } = internal;
  const fromCapture =
    !trigger &&
    (internal.fromCapture === true || captureOutput !== undefined || isCaptureInput(request.input));
  const last = submissionDefaults(task ?? undefined, request);
  const { selection, alias } = selectRunDefaults(connections, {
    requested: request.model ?? null,
    last: last?.snapshot.model ?? null,
  });
  const model = resolveRunModel(connections, selection);
  if (
    internal.expectedVoiceModel &&
    canonicalJson(internal.expectedVoiceModel) !== canonicalJson(model)
  )
    throw new Error('The model connection changed. Review the command again.');
  const aliasDefaults = resolveAliasDefaults(alias);
  const thinkingLevel = resolveRunThinkingLevel(
    connections,
    model,
    request.thinkingLevel ?? aliasDefaults.thinkingLevel,
    catalog,
  );
  const contextWindow = catalog.contextWindow(
    model,
    request.contextChoice ?? aliasDefaults.contextChoice,
  );
  const computer = runComputer(request, last, internal);
  const snapshot: RunSnapshot = {
    input: request.input,
    instructions,
    model,
    tools: [...(request.tools ?? last?.snapshot.tools ?? DEFAULT_RUN_TOOLS)],
    // Runs with memory search and learn through the service memory authority (harness slot).
    memory: request.memory ?? last?.snapshot.memory ?? true,
    background: trigger !== undefined || isBackgroundOrigin(internal.origin),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(request.branchBefore ? { branchBefore: request.branchBefore } : {}),
    ...(isFromCommand(request, task, onBranch) ? { fromCommand: true } : {}),
    ...(trigger ? { trigger } : {}),
    ...(lite && !computer ? { lite } : {}),
    ...(computer ? { computer } : {}),
    ...(captureOutput && !trigger ? { captureOutput } : {}),
    ...(fromCapture ? { fromCapture: true as const } : {}),
  };
  if (runInputSize(snapshot) > CONTEXT_BUDGET)
    throw new Error('The combined input and parameters exceed the context budget.');
  return snapshot;
}

/**
 * The computer use a run freezes (`RunSnapshot.computer`). An automation's run takes exactly what
 * the automation passed (its grant or trial, `InternalSubmitOptions.computer`), and no other run
 * it starts may act on the computer. A person's run takes the bindings and default browser the
 * request names, else those of the task's last run; a follow-up copies only those, never a grant
 * or a trial, so a task started from Atd for Chrome keeps opening websites there.
 * Nothing here selects a delivery: the host picks one per step, and only a person's run lets it
 * fall back to the foreground on an app (computer/foreground.ts).
 */
function runComputer(
  request: SubmitTaskRequest,
  last: TaskRun | undefined,
  internal: InternalSubmitOptions,
): RunComputer | undefined {
  if (internal.computer) return internal.computer;
  if (internal.trigger) return undefined;
  const source = request.computer ?? last?.snapshot.computer;
  if (!source) return undefined;
  return {
    bindingIds: [...source.bindingIds],
    ...(source.browser ? { browser: source.browser } : {}),
  };
}

/**
 * Whether the run's prompt is command material (`RunSnapshot.fromCommand`): the client launched a
 * saved command, or the prompt replaces a command run's prompt (edit and resend, regenerate), which
 * the client submits as plain text built from that run's input. A replaced queued follow-up was the
 * user's own words, whichever run it joined.
 */
function isFromCommand(
  request: SubmitTaskRequest,
  task: AgentTask | null,
  onBranch: BranchUserEntries | null,
): boolean {
  if (request.fromCommand) return true;
  const prompted = request.branchBefore && onBranch?.get(request.branchBefore);
  if (!prompted) return false;
  return task?.runs.find((run) => run.id === prompted)?.snapshot.fromCommand === true;
}

/**
 * A task's user message entries on its current branch, as its transcript shows them, each mapped
 * to the run whose prompt it is, or to undefined for a queued steer or follow-up.
 */
export type BranchUserEntries = ReadonlyMap<string, string | undefined>;

/**
 * The user message entries a request's `branchBefore` may name: those its task's transcript
 * shows, live (through the task's runner) or read from the session file; null when it replaces
 * nothing.
 */
export async function branchUserEntries(
  ctx: RunnerContext,
  runner: TaskRunner | undefined,
  request: SubmitTaskRequest,
): Promise<BranchUserEntries | null> {
  const { taskId, branchBefore } = request;
  if (branchBefore === undefined) return null;
  if (!taskId || !ctx.ledger.data.tasks.some((task) => task.id === taskId))
    throw new TypeError('Invalid data: branchBefore needs an existing task.');
  const view = await taskView(ctx, runner, taskId);
  return userEntries(view.blocks);
}

/** The user messages a task's transcript shows, by session entry (`entryId`). */
function userEntries(blocks: readonly ServiceBlock[]): Map<string, string | undefined> {
  const entries = new Map<string, string | undefined>();
  for (const block of blocks)
    if (block.kind === 'user' && block.entryId)
      entries.set(block.entryId, block.prompt ? block.runId : undefined);
  return entries;
}

/**
 * Refuses a `branchBefore` that is not one of `onBranch`, the task's user message entries as its
 * transcript showed them at acceptance. Execution checks the entry again on the session itself.
 */
export function checkBranchBefore(
  branchBefore: string | undefined,
  onBranch: BranchUserEntries | null,
): void {
  if (branchBefore !== undefined && !onBranch?.has(branchBefore))
    throw new TypeError(
      "Invalid data: the message to replace is not a user message on the task's current branch.",
    );
}
