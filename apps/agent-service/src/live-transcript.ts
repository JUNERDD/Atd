import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { AgentSession, SessionManager } from '@earendil-works/pi-coding-agent';
import type { QueueState, ServiceBlock } from '@atd/agent-contracts';
import { NestedStepLog } from './codemode/steps.js';
import type { RunningCompaction } from './compaction/records.js';
import { GenerationClock } from './generation.js';
import { SUBAGENT_TOOL } from './subagents/tool-contract.js';
import type { TelemetryObservation } from './telemetry/index.js';
import { TrailingFlush } from './trailing-flush.js';
import { nextRetrying, type RetryingRequest } from './transcript-retry.js';
import { subagentRows, type SubagentRow } from './transcript-details/subagent.js';
import {
  diffServiceBlocks,
  fromServiceBranch,
  projectServiceBlocks,
  recordedCallIds,
  toolPartialText,
  type ServiceBranchItem,
} from './transcript.js';

type AgentMessage = AgentSession['messages'][number];

/**
 * Roles Pi appends as `message` entries only after its listeners saw their `message_end`
 * (`AgentSession._handleAgentEvent`). A custom message becomes a `custom_message` entry instead.
 */
const APPENDED_AFTER_END = new Set<AgentMessage['role']>([
  'system',
  'user',
  'assistant',
  'toolResult',
]);

/**
 * Window in which streamed deltas (`message_update`, `tool_execution_update`, and the start and
 * end of the calls a codemode script makes, which may come in bursts of up to its step limit)
 * coalesce into one reprojection, about one patch per display frame at 30 fps. Every other event
 * flushes first.
 */
export const STREAM_COALESCE_MS = 33;

/**
 * Serialized length (UTF-16 code units) above which a snapshot patch goes out as a `reload`
 * marker instead of inline: every block of a long session with large tool outputs can exceed the
 * shell's 64 MiB frame limit, and a frame that size stalls every connection it is sent to.
 */
export const INLINE_SNAPSHOT_MAX_LENGTH = 4 * 1024 * 1024;
/** Live tail bounds for streamed tool partial output; full output settles into the result. */
export const TOOL_PARTIAL_MAX_LENGTH = 64 * 1024;
export const TOOL_PARTIAL_MAX_LINES = 500;
const PARTIAL_TRUNCATED_PREFIX = '…\n';

export interface TranscriptPatchData {
  revision: number;
  snapshot: boolean;
  /** A snapshot too large to inline: `blocks` is empty, and clients load the transcript. */
  reload?: true;
  blocks: ServiceBlock[];
  removed: string[];
}

export interface LiveTranscriptSink {
  publish: (runId: string, patch: TranscriptPatchData) => void;
  /** The whole pending queue after it changed; clients hold no other live queue source. */
  queue: (runId: string, queue: QueueState) => void;
  sessionFile: (file: string) => void;
  observation?: () => TelemetryObservation | undefined;
}

/**
 * Live transcript of one Pi session. Subscribes to session events, reprojects
 * the 0.99 branch on every change, and publishes patches; the cold path in
 * the runner reuses the same projection so the two cannot diverge. It also
 * publishes Pi's mid-run queue whenever it changes, and times each assistant
 * message and its thoughts (generation.ts), recording each time in the session
 * as the message or thought ends.
 *
 * Streamed deltas reproject at most once per `STREAM_COALESCE_MS`; any other event, a snapshot
 * and disposal publish the owed delta first, so patches keep their order relative to message
 * ends, queue updates and the run status that follows the session's last event. The revision
 * advances only with a published patch: clients apply patch `revision + 1` and reseed on a gap.
 *
 * A message joins the projection at its `message_end`, as in a child's live transcript
 * (subagents/child-transcript.ts). Pi appends it to the branch only after notifying listeners, so
 * until the branch holds it the projection adds it from the event, as the entry it becomes.
 */
export class LiveTranscript {
  private blocks: ServiceBlock[] = [];
  private revision = 0;
  private readonly streamed = new TrailingFlush(() => this.reproject(false), STREAM_COALESCE_MS);
  /** Latest streamed text of each model-issued call, until the branch holds its result. */
  private readonly partials = new Map<string, string>();
  /**
   * Bounded result rows from each `subagent` call's latest partial details: its cards track
   * children until the branch holds its result. Other tools' partial details are not kept.
   */
  private readonly subagentProgress = new Map<string, SubagentRow[]>();
  /**
   * Calls running `codemode` scripts made, from the nested `tool_execution_*` events pi reports
   * with `parentToolCallId`; a call's steps leave once the branch holds its result, whose details
   * hold them. A nested call shows only as such a step.
   */
  private readonly codemodeSteps = new NestedStepLog();
  private readonly generation = new GenerationClock();
  private partial: AssistantMessage | undefined;
  /**
   * The last message to end, until the branch holds that object; `endedAt` stands in for its entry
   * time. Without it, the reprojection at an assistant's end, which drops the partial, would
   * publish the message removed until the next event added it back.
   */
  private ended: { message: AgentMessage; endedAt: number } | undefined;
  private retrying: RetryingRequest | null = null;
  private queue: QueueState = { steering: [], followUp: [] };
  /** Open `batchQueue` edits; their intermediate queue states stay unpublished. */
  private queueBatches = 0;

  constructor(
    private readonly session: AgentSession,
    private readonly manager: SessionManager,
    private readonly sink: LiveTranscriptSink,
    private readonly runId: () => string,
    /** The task's first run (see `ProjectServiceBlocksInput.firstRunId`). */
    private readonly firstRunId: string,
    /** The compaction the session runs now (compaction/observer.ts). */
    private readonly compacting: () => RunningCompaction | null,
  ) {}

  attach(): void {
    this.session.subscribe((event) => {
      if (event.type === 'queue_update') {
        this.streamed.flush();
        this.queue = { steering: [...event.steering], followUp: [...event.followUp] };
        if (this.queueBatches === 0) this.sink.queue(this.runId(), this.queueState());
        return;
      }
      this.retrying = nextRetrying(this.retrying, event);
      if (
        event.type === 'turn_start' ||
        event.type === 'agent_end' ||
        event.type === 'message_start' ||
        event.type === 'message_update' ||
        event.type === 'message_end'
      ) {
        // Pi persists the message itself after this listener, so its records precede it; the
        // projection joins them by message timestamp and thinking block id.
        const observation = event.type === 'turn_start' ? this.sink.observation?.() : undefined;
        for (const { customType, data } of this.generation.observe(event, observation))
          this.manager.appendCustomEntry(customType, data);
      }
      if (event.type === 'message_update' && event.message.role === 'assistant')
        this.partial = event.message;
      if (event.type === 'message_end') {
        if (event.message.role === 'assistant') this.partial = undefined;
        if (APPENDED_AFTER_END.has(event.message.role))
          this.ended = { message: event.message, endedAt: Date.now() };
        const file = this.session.sessionFile;
        if (file) this.sink.sessionFile(file);
      }
      let partialChanged = false;
      if (event.type === 'tool_execution_update' && !event.parentToolCallId) {
        const clamped = clampToolPartial(toolPartialText(event.partialResult));
        if (this.partials.get(event.toolCallId) !== clamped) {
          this.partials.set(event.toolCallId, clamped);
          partialChanged = true;
        }
        if (event.toolName === SUBAGENT_TOOL) {
          this.subagentProgress.set(event.toolCallId, subagentRows(partialDetails(event)));
          partialChanged = true;
        }
      }
      if (event.type === 'tool_execution_start' && event.parentToolCallId)
        this.codemodeSteps.start(
          event.parentToolCallId,
          event.toolCallId,
          event.toolName,
          event.args,
        );
      if (event.type === 'tool_execution_end' && event.parentToolCallId)
        this.codemodeSteps.end(event.toolCallId, resultParts(event.result), event.isError);
      if (
        event.type === 'message_update' ||
        partialChanged ||
        ((event.type === 'tool_execution_start' || event.type === 'tool_execution_end') &&
          event.parentToolCallId)
      )
        this.streamed.schedule();
      else if (event.type !== 'tool_execution_update') this.reproject(false);
    });
  }

  snapshot(): { revision: number; blocks: ServiceBlock[] } {
    this.streamed.flush();
    return { revision: this.revision, blocks: [...this.blocks] };
  }

  queueState(): QueueState {
    return { steering: [...this.queue.steering], followUp: [...this.queue.followUp] };
  }

  /**
   * Runs a multi-step queue edit and publishes only the queue it leaves. Pi can
   * only clear both lists and re-queue, which may span ticks (extension input
   * handlers run per message), and a transient empty queue would close the
   * client's queue view mid-edit.
   */
  async batchQueue<T>(edit: () => Promise<T>): Promise<T> {
    this.queueBatches += 1;
    try {
      return await edit();
    } finally {
      this.queueBatches -= 1;
      if (this.queueBatches === 0) this.sink.queue(this.runId(), this.queueState());
    }
  }

  /** Publishes the owed streamed delta before the session goes away. */
  dispose(): void {
    this.streamed.flush();
  }

  reproject(snapshot: boolean): void {
    this.streamed.cancel();
    const branch = this.branch();
    this.release(branch);
    const runId = this.runId();
    const next = projectServiceBlocks({
      branch,
      partial: this.partial,
      firstTokenAt: this.partial && this.generation.firstOutputAt(this.partial.timestamp),
      partials: this.partials,
      subagentProgress: this.subagentProgress,
      codemodeProgress: this.codemodeSteps.lists,
      firstRunId: this.firstRunId,
      live: true,
      compacting: this.compacting(),
      retrying: this.retrying,
    });
    const patch = diffServiceBlocks(this.blocks, next);
    this.blocks = next;
    if (!patch.blocks.length && !patch.removed.length && !snapshot) return;
    this.revision += 1;
    const blocks = snapshot ? next : patch.blocks;
    if (JSON.stringify(blocks).length > INLINE_SNAPSHOT_MAX_LENGTH)
      return this.sink.publish(runId, {
        revision: this.revision,
        snapshot,
        reload: true,
        blocks: [],
        removed: [],
      });
    this.sink.publish(runId, {
      revision: this.revision,
      snapshot,
      blocks,
      removed: snapshot ? [] : patch.removed,
    });
  }

  /** Pi's branch, then the ended message while Pi has not appended it. */
  private branch(): ServiceBranchItem[] {
    const entries = this.manager.getBranch();
    const items = fromServiceBranch(entries);
    const ended = this.ended;
    if (!ended) return items;
    if (entries.some((entry) => entry.type === 'message' && entry.message === ended.message)) {
      this.ended = undefined;
      return items;
    }
    return [...items, { type: 'message', message: ended.message, endedAt: ended.endedAt }];
  }

  /**
   * Drops the streamed state of the calls whose results `branch` holds; the projection shows
   * those results instead. A call ending is not enough: in a parallel batch Pi ends each call
   * (`tool_execution_end`) as it finishes but creates the batch's toolResult messages only once
   * its last call ended, so a finished call reads as running, with what it streamed, until its
   * own result is on the branch.
   */
  private release(branch: readonly ServiceBranchItem[]): void {
    for (const id of recordedCallIds(branch)) {
      this.partials.delete(id);
      this.subagentProgress.delete(id);
      this.codemodeSteps.take(id);
    }
  }
}

/** A tool update's streamed `details` (`AgentToolResult.details`); untrusted until projected. */
function partialDetails(event: { partialResult: unknown }): unknown {
  const partial = event.partialResult;
  return partial && typeof partial === 'object' && 'details' in partial
    ? partial.details
    : undefined;
}

/** A tool result's `content` and `details` (`AgentToolResult`); untrusted until projected. */
function resultParts(result: unknown): { content?: unknown; details?: unknown } {
  return result && typeof result === 'object' ? result : {};
}

/** Keeps the live tail of streamed tool output within display bounds on a whole-line boundary. */
export function clampToolPartial(text: string): string {
  if (!text) return text;
  let tail = text;
  let truncated = false;
  const maxBody = TOOL_PARTIAL_MAX_LENGTH - PARTIAL_TRUNCATED_PREFIX.length;
  if (tail.length > TOOL_PARTIAL_MAX_LENGTH) {
    truncated = true;
    let start = tail.length - maxBody;
    const code = tail.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) start += 1;
    tail = tail.slice(start);
    const newline = tail.indexOf('\n');
    if (newline >= 0 && newline < tail.length - 1) tail = tail.slice(newline + 1);
  }
  const lines = tail.split('\n');
  if (lines.length > TOOL_PARTIAL_MAX_LINES) {
    truncated = true;
    tail = lines.slice(-TOOL_PARTIAL_MAX_LINES).join('\n');
  }
  return truncated ? `${PARTIAL_TRUNCATED_PREFIX}${tail}` : tail;
}
