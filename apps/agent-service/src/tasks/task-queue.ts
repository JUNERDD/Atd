import { ConflictError } from '../errors.js';
import type { AgentTask, QueueGuard, QueueState } from '@atd/agent-contracts';
import type { LiveState } from '../live-state.js';
import { HeldQueue } from './held-queue.js';
import { replaceFollowUps, withinQueue } from './queue-replace.js';

/** What a task's queue needs from its runner (task-runner.ts). */
export interface TaskQueueDeps {
  task: () => AgentTask;
  /** The task's live session, null while it has none. */
  live: () => LiveState | null;
  /** Whether Stop was requested for the task's current run. */
  stopped: () => boolean;
  /** Lets a steer past an approval or a question still pending (confirms.ts `interject`). */
  interject: (undelivered: () => boolean) => Promise<void>;
  /** Announces the queue a change of the held queue leaves (`queue.update`). */
  publish: (queue: QueueState) => void;
}

/**
 * The messages the user queues for a task's active run until it delivers them: on the live Pi
 * session, which delivers them into the run and publishes its queue itself (live-transcript.ts),
 * or kept out of a lite session until a full one takes them (held-queue.ts). The renderer reads
 * the result as one queue either way (`QueueState`, `queue.update`).
 */
export class TaskQueue {
  readonly held: HeldQueue;
  private call:
    | {
        runId: string;
        revise: (delivered?: boolean) => void;
        edits: Set<Promise<unknown>>;
        unsubscribe?: () => void;
      }
    | undefined;

  constructor(private readonly deps: TaskQueueDeps) {
    this.held = new HeldQueue(deps.publish);
  }

  openCall(runId: string, revise: (delivered?: boolean) => void) {
    this.call = { runId, revise, edits: new Set() };
  }

  /** Close before accepting a successor, while the ledger can still say running. */
  async closeCall() {
    const call = this.call;
    if (!call) return;
    this.call = undefined;
    // Pi's input hooks can finish after its last turn. Keep undelivered user input
    // for an ordinary follow-up, never for an unrelated command in this plan.
    await Promise.allSettled(call.edits);
    call.unsubscribe?.();
    if (this.deps.stopped()) return;
    const session = this.deps.live()?.session;
    if (this.held.isHolding()) {
      if (this.held.state()?.followUp.length) call.revise();
    } else if (
      session &&
      (session.getSteeringMessages().length || session.getFollowUpMessages().length)
    ) {
      call.revise();
      const { steering, followUp } = session.clearQueue();
      this.held.start();
      for (const text of [...steering, ...followUp]) this.held.add(text);
    }
  }

  private async edit<T>(change: () => Promise<T>): Promise<T> {
    const run = this.deps.task().runs.at(-1);
    if (run?.voice?.kind !== 'call') return change();
    const call = this.call;
    const session = this.deps.live()?.session;
    if (
      call?.runId !== run.id ||
      this.deps.stopped() ||
      !['running', 'awaiting_input', 'awaiting_confirmation'].includes(run.status) ||
      (!this.held.isHolding() && !session?.isStreaming)
    )
      throw new ConflictError('The voice turn changed. Review the message before sending.');
    call.revise();
    // A model may finish planning between an edit and Pi actually delivering it.
    if (!this.held.isHolding() && session && !call.unsubscribe) {
      call.unsubscribe = session.subscribe((event) => {
        if (event.type === 'message_start' && event.message.role === 'user') call.revise(true);
      });
    }
    const editing = change();
    call.edits.add(editing);
    try {
      return await editing;
    } finally {
      call.edits.delete(editing);
    }
  }

  state(): QueueState {
    return (
      this.held.state() ??
      this.deps.live()?.transcript.queueState() ?? { steering: [], followUp: [] }
    );
  }

  // Lives as long as the run: withdrawal or delivery never re-arms an operation.
  private guarded = { runId: '', entries: new Map<string, Promise<void>>() };

  async protectedAdd(
    text: string,
    mode: 'followUp' | 'steer',
    guard: QueueGuard,
    pending: () => boolean,
  ) {
    const { expectedRunId, operationId } = guard;
    const current = this.deps.task().runs.at(-1);
    if (!current || current.id !== expectedRunId)
      throw new ConflictError('The active run changed.');
    if (this.guarded.runId !== current.id) this.guarded = { runId: current.id, entries: new Map() };
    const { entries } = this.guarded;
    const known = entries.get(operationId);
    if (known) return known;
    if (!text.trim() || entries.size >= 128)
      throw new ConflictError('Review this message before sending.');
    // Reserve synchronously, then check the live run immediately before calling Pi.
    const accepted = Promise.resolve().then(async () => {
      const run = this.deps.task().runs.at(-1);
      const live = this.deps.live();
      if (
        !live?.session.isStreaming ||
        run?.id !== expectedRunId ||
        run.status !== 'running' ||
        run.snapshot.lite ||
        (run.voiceStep?.plugin && run.voiceStep.plugin.dispatch !== 'prompt') ||
        this.held.isHolding() ||
        pending() ||
        this.deps.stopped()
      )
        throw new ConflictError('The run cannot take a spoken message right now.');
      await this.edit(() => this.deliver(live, text, mode));
    });
    entries.set(operationId, accepted);
    return accepted;
  }

  async add(text: string, mode: 'followUp' | 'steer'): Promise<void> {
    await this.edit(async () => {
      if (this.held.isHolding() && !this.deps.stopped()) return this.held.add(text);
      const live = this.active();
      await this.deliver(live, text, mode);
      // A steer is sent to be read now, so it cannot wait behind an approval or a question.
      if (mode === 'steer')
        await this.deps.interject(() => live.session.getSteeringMessages().length > 0);
    });
  }

  private async deliver(live: LiveState, text: string, mode: 'followUp' | 'steer') {
    // Pi runs skill and template expansion on every queued entry, but with no
    // skills or prompt templates loaded, `/skill:` text stays as written.
    if (mode === 'followUp') await live.session.followUp(text);
    else await live.session.steer(text);
    this.withdrawIfStopped(live);
  }

  async replace(followUp: string[]): Promise<QueueState> {
    const queued = this.held.state()?.followUp ?? this.active().session.getFollowUpMessages();
    if (!withinQueue(followUp, queued))
      throw new ConflictError('The queue changed before this edit. Try again.');
    if (queued.length === followUp.length && queued.every((text, i) => text === followUp[i]))
      return this.state();
    return this.edit(async () => {
      if (this.held.isHolding() && !this.deps.stopped()) return this.held.replace(followUp);
      const live = this.active();
      return live.transcript.batchQueue(async () => {
        const queue = await replaceFollowUps(live.session, followUp);
        this.withdrawIfStopped(live);
        return queue;
      });
    });
  }

  /**
   * Takes everything queued back out, undelivered, for Stop to return. Pi's abort keeps its queue,
   * and the next prompt would deliver it into an unrelated run, so Stop withdraws it first, as Pi's
   * own Stop restores it to the editor. Held messages follow what a full session already took over.
   */
  withdraw(): QueueState {
    const queued = this.deps.live()?.session.clearQueue() ?? { steering: [], followUp: [] };
    return { ...queued, followUp: [...queued.followUp, ...this.held.withdraw()] };
  }

  private active(): LiveState {
    const live = this.deps.live();
    if (!live || this.deps.stopped()) throw new Error('The task has no active run.');
    return live;
  }

  /**
   * Stop withdraws the queue once, but an edit that was still validating or in
   * Pi's input handlers lands afterwards; take it back out so it cannot reach
   * a later run, and fail so the caller keeps its text.
   */
  private withdrawIfStopped(live: LiveState): void {
    if (!this.deps.stopped()) return;
    live.session.clearQueue();
    throw new Error('The task stopped before the message was queued.');
  }
}
