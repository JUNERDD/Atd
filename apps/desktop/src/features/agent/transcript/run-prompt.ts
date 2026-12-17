import { isPluginDispatchRun, spokenAgentMarkerId } from '@atd/agent-contracts';
import {
  isActive,
  type ResolvedModel,
  type RunSnapshot,
  type TaskRun,
} from '../../../client/agent/task-schema';
import type { Block, BlockOf } from '../../../client/agent/transcript-schema';

/** Display name for a frozen or legacy model reference; empty when the run is unknown. */
export function modelNameForRun(run: TaskRun | undefined): string {
  if (isPluginDispatchRun(run)) return run?.voiceStep?.plugin?.pluginId ?? '';
  const model: ResolvedModel | undefined = run?.snapshot.model;
  if (!model) return '';
  return 'definition' in model ? model.definition.name : model.modelId;
}

/** A host marker splits turns and anchors navigation without being a new user message.
 * Queued messages on the same run have their own ids and stay ordinary messages. */
export function isVoiceAgentMarker(user: BlockOf<'user'> | null) {
  return !!user && !user.prompt && !user.entryId && user.id === spokenAgentMarkerId(user.runId);
}

/** Pending-bubble text before the first user block arrives: instruction first. */
export function pendingMessageText(snapshot: RunSnapshot): string {
  return snapshot.instructions || inputMessageText(snapshot.input) || snapshot.command?.name || '';
}

/** A sent input's bubble text before its prompt block arrives: its text, else its files. */
export function inputMessageText(input: RunSnapshot['input']): string {
  return input.text || input.files.map((file) => file.name).join(', ');
}

/**
 * The run whose prompt `block` is. Queued follow-ups have none, and neither has a prompt the task's
 * runs do not list yet: guessing another run would draw that run's input into this bubble.
 */
export function promptRun(runs: readonly TaskRun[], block: BlockOf<'user'>): TaskRun | undefined {
  return block.prompt ? runs.find((run) => run.id === block.runId) : undefined;
}

export interface ResolvedTurnRun {
  continuation: boolean;
  /** The turn's prompted or continuation run; undefined for non-prompt dispatches and follow-ups. */
  run: TaskRun | undefined;
  /** The run whose spoken-command receipt applies (`run`, or a non-prompt plugin dispatch). */
  receiptRun: TaskRun | undefined;
}

/** Resolves the run and receipt owner for a transcript turn's leading user block. */
export function resolveTurnRun(
  user: BlockOf<'user'> | null,
  runs: readonly TaskRun[],
): ResolvedTurnRun {
  if (!user) return { continuation: false, run: undefined, receiptRun: undefined };
  if (isVoiceAgentMarker(user)) {
    const run = runs.find(
      (candidate) => candidate.id === user.runId && Boolean(candidate.voiceContinuation),
    );
    return { continuation: true, run, receiptRun: run };
  }
  const run = promptRun(runs, user);
  if (run) return { continuation: false, run, receiptRun: run };
  const dispatch =
    !user.entryId && !user.prompt
      ? runs.find((candidate) => candidate.id === user.runId && isPluginDispatchRun(candidate))
      : undefined;
  return { continuation: false, run: undefined, receiptRun: dispatch };
}

/**
 * The latest run while its prompt has no user block yet, so the transcript draws it from the run
 * (`PendingTurn`). A task's first run stays pending until any user block arrives, failed or not,
 * so what was sent never disappears; a later run only while it is active, matched by its own
 * flagged prompt, since an earlier turn's message must not stand in for it.
 */
export function pendingPromptRun(runs: TaskRun[], blocks: Block[]): TaskRun | undefined {
  const run = runs.at(-1);
  if (!run) return undefined;
  if (!blocks.some((block) => block.kind === 'user')) return run;
  if (!isActive(run.status)) return undefined;
  // A plugin dispatch is recorded as a plain user message, with no editable prompt.
  const dispatch = isPluginDispatchRun(run);
  const prompted = blocks.some(
    (block) =>
      block.kind === 'user' &&
      block.runId === run.id &&
      (block.prompt || dispatch || isVoiceAgentMarker(block)),
  );
  return prompted ? undefined : run;
}
