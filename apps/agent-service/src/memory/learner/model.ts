import { randomUUID } from 'node:crypto';
import { withInferencePurpose } from '../../providers/chatgpt-usage.js';
import { inferenceError } from '../../providers/inference-result.js';
import { errorMessage } from '@atd/agent-contracts';
import type { Api, Model } from '@earendil-works/pi-ai';
import type { ModelRuntime, SessionEntry } from '@earendil-works/pi-coding-agent';
import type { Logger } from '../../logging.js';
import type { TelemetryService } from '../../telemetry/index.js';
import type { LearnerCommit, MemoryRunScope, MemoryRuntimeStore } from '../engine-types.js';
import { parseLearnerReply, replyChannel, type LearnerReply } from './ops.js';
import { LEARNER_SYSTEM_PROMPT, learnerPrompt, localDate } from './prompts.js';
import { currentMemoryView, learningTranscript } from './transcript.js';
import type { LearnerRequest } from './triggers.js';

/** What a review reads from the task's live session, like the auto reviewer (auto-review.ts). */
export interface LearnerSource {
  /** The run's model runtime; a review makes one non-chat completion on it. */
  models: Pick<ModelRuntime, 'completeSimple'>;
  /** The model the session runs now; the review runs on it without thinking. */
  model: Model<Api>;
  branch: () => SessionEntry[];
}

/** What the learner needs from its session's host; index.ts says how the cutover builds it. */
export interface LearnerHost {
  telemetry?: TelemetryService | undefined;
  store: MemoryRuntimeStore;
  /** The memory scope of the run the session serves now, not of the run that built it. */
  scope: () => MemoryRunScope;
  /** The session's model and branch; null while none is live, which skips the review. */
  source: () => LearnerSource | null;
  log: Logger;
}

/** Room for a few concise units or one skill proposal; a longer reply is cut and fails to parse. */
const LEARNER_MAX_TOKENS = 4096;
/** One review's model call. Reviews run in the background; a closing session caps them sooner. */
export const REVIEW_TIMEOUT_MS = 90_000;

/** Learner commits per store, applied one at a time across every task's learner. */
const commits = new WeakMap<MemoryRuntimeStore, Promise<unknown>>();

/**
 * One memory review. The policy version is read before anything else, so a write that lands while
 * the review reads or waits for the model (a tool, Settings, another learner) makes its commit
 * stale and the store writes nothing. Failures are logged; a review never fails the task.
 */
export async function runLearnerJob(
  host: LearnerHost,
  request: LearnerRequest,
  signal: AbortSignal,
): Promise<void> {
  const scope = host.scope();
  const observation = host.telemetry?.capture();
  let outcome: 'completed' | 'failed' | undefined;
  const fields = { taskId: scope.taskId, runId: scope.runId, trigger: request.trigger };
  try {
    const source = host.store.canLearn(scope) ? host.source() : null;
    if (!source) return;
    const version = host.store.currentPolicyVersion();
    const units = await host.store.enabledUnits();
    const conversation = learningTranscript(source.branch(), units);
    if (!conversation.messages) return;
    const memories = currentMemoryView(units);
    const prompt = learnerPrompt({
      today: localDate(new Date()),
      request,
      memories: memories.text,
      conversation: conversation.text,
    });
    // A trigger may be ineligible or find nothing to review. Count only actual model reviews.
    outcome = 'failed';
    const parsed = parseLearnerReply(await completeLearner(source, prompt, signal));
    if (!parsed) {
      host.log.warn('A memory review answered without operations.', fields);
      return;
    }
    const { ops, dropped } = parsed;
    if (dropped.length)
      host.log.debug('A memory review dropped operations.', { ...fields, reasons: dropped });
    if (signal.aborted) return;
    if (!ops.length) {
      outcome = 'completed';
      return;
    }
    // The store replaces only the bodies the review saw (learn-commit.ts).
    const commit = await serialized(host.store, () =>
      host.store.commitLearned(ops, scope, version, request.trigger, memories.bodies),
    );
    outcome = 'completed';
    host.log.info('A memory review committed.', {
      ...fields,
      applied: commit.applied,
      proposed: commit.proposed,
      skipped: commit.skipped.length,
    });
    if (commit.skipped.length)
      host.log.debug('The memory store skipped operations.', {
        ...fields,
        reasons: commit.skipped,
      });
  } catch (error) {
    if (signal.aborted) return;
    host.log.warn('A memory review failed; the task is unaffected.', {
      ...fields,
      error: errorMessage(error),
    });
  } finally {
    if (outcome)
      observation?.observe(
        'memory_review',
        outcome === 'failed' && signal.aborted ? 'cancelled' : outcome,
      );
  }
}

/**
 * The review's one completion on the run's model: its own session id (providers that route by
 * session read it, as for the auto reviewer), a bounded reply and a timeout on top of `signal`.
 * Rejects when the call fails, is aborted or returns a truncated response.
 */
export async function completeLearner(
  source: LearnerSource,
  prompt: string,
  signal: AbortSignal,
): Promise<LearnerReply> {
  const result = await withInferencePurpose(true, () =>
    source.models.completeSimple(
      source.model,
      {
        systemPrompt: LEARNER_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
      },
      {
        maxTokens: Math.min(LEARNER_MAX_TOKENS, source.model.maxTokens),
        sessionId: randomUUID(),
        signal: AbortSignal.any([signal, AbortSignal.timeout(REVIEW_TIMEOUT_MS)]),
      },
    ),
  );
  const error = inferenceError(result);
  if (error) throw new Error(error);
  return replyChannel(result.content);
}

function serialized(
  store: MemoryRuntimeStore,
  commit: () => Promise<LearnerCommit>,
): Promise<LearnerCommit> {
  const next = (commits.get(store) ?? Promise.resolve()).then(commit);
  commits.set(
    store,
    next.catch(() => undefined),
  );
  return next;
}
