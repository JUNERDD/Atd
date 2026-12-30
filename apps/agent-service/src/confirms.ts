import { randomUUID } from 'node:crypto';
import {
  errorMessage,
  grantKey,
  type GrantScope,
  type PermissionAnswer,
  type PermissionRequest,
} from '@atd/agent-contracts';
import type { EventLog } from './event-log.js';
import { ConflictError, STOPPED_CONFIRM_MESSAGE } from './errors.js';
import { Ledger } from './ledger.js';
import type { Logger } from './logging.js';
import { runObservation, type TelemetryService } from './telemetry/index.js';

export interface ConfirmWaiter {
  /** Whose request it waits on, which `runStatus` reads. */
  request: Pick<PermissionRequest, 'taskId' | 'runId' | 'kind' | 'createdAt'>;
  resolve: (answer: PermissionAnswer) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  cleanup: () => void;
}

/** What a run's requests still waiting make its status (`ConfirmStore.runStatus`). */
export type WaitingStatus = 'awaiting_confirmation' | 'awaiting_input' | 'running';

const CONFIRM_TTL_MS = 30 * 60 * 1000;

/**
 * Pending human-in-the-loop requests, listed from the ledger; replies must match
 * id + revision + kind. Only this process holds their waiters, so a restart
 * drops them (`recover`).
 */
export class ConfirmStore {
  private readonly waiters = new Map<string, ConfirmWaiter>();
  /** Requests only their own answer settles: a session grant on their scope passes them by. */
  private readonly ownAnswerOnly = new Set<string>();
  /** Per task: whether the message the user cut in with is still undelivered. */
  private readonly interjections = new Map<string, () => boolean>();

  constructor(
    private readonly ledger: Ledger,
    private readonly events: EventLog,
    private readonly log: Logger,
    private readonly telemetry?: TelemetryService,
  ) {}

  pending(): PermissionRequest[] {
    return [...this.ledger.data.pendingConfirms].sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );
  }

  forTask(taskId: string): PermissionRequest[] {
    return this.pending().filter((request) => request.taskId === taskId);
  }

  /**
   * What a run's requests still waiting make its status: `awaiting_confirmation` while one of its
   * confirmations waits, else `awaiting_input` while one of its questions does, else `running`.
   * Parallel calls (reads, subagents) can wait at once, so a call whose request ended sets this
   * rather than `running`. Its own request no longer counts by then: every way a request ends
   * drops its waiter before the caller resumes.
   */
  runStatus(taskId: string, runId: string): WaitingStatus {
    let status: WaitingStatus = 'running';
    for (const { request } of this.waiters.values()) {
      if (request.taskId !== taskId || request.runId !== runId) continue;
      if (request.kind === 'confirmation') return 'awaiting_confirmation';
      status = 'awaiting_input';
    }
    return status;
  }

  /**
   * Raises a confirmation/input request and waits for the reply. Disconnects do
   * not cancel the wait; abort (run cancel) and expiry reject it instead.
   * `ownAnswerOnly` is for a request no session grant may answer (harness/gate.ts):
   * `grantPending` leaves it waiting for its own reply. `listed` runs once the request is listed
   * and waiting, so `runStatus` already counts it; it must not throw.
   */
  async request(
    draft: PermissionRequestDraft,
    signal?: AbortSignal,
    options: { ownAnswerOnly?: boolean; listed?: () => void } = {},
  ): Promise<PermissionAnswer> {
    if (this.interjecting(draft.taskId)) return supersededAnswer(draft);
    const stamp = { id: randomUUID(), revision: 1, createdAt: new Date().toISOString() };
    const created: PermissionRequest =
      draft.kind === 'confirmation' ? { ...draft, ...stamp } : { ...draft, ...stamp };
    // Marked before it is listed, so no sweep ever sees it unmarked.
    if (options.ownAnswerOnly) this.ownAnswerOnly.add(created.id);
    try {
      await this.ledger.change((data) => {
        data.pendingConfirms.push(created);
      });
    } catch (error) {
      this.ownAnswerOnly.delete(created.id);
      throw error;
    }
    this.events.publish({
      taskId: created.taskId,
      runId: created.runId,
      executionId: created.executionId,
      type: 'confirm.requested',
      data: { request: created },
    });
    const answer = new Promise<PermissionAnswer>((resolve, reject) => {
      const abort = () => {
        this.takeWaiter(created.id, 'cancelled')?.reject(new Error(STOPPED_CONFIRM_MESSAGE));
        // A subagent can abort while its parent run keeps going, so no cancelRun follows.
        void this.withdraw(created);
      };
      const waiter: ConfirmWaiter = {
        request: created,
        resolve,
        reject,
        // `expire` logs its own write failure, so nothing awaits it.
        timer: setTimeout(() => void this.expire(created.id), CONFIRM_TTL_MS),
        cleanup: () => {
          if (waiter.timer) clearTimeout(waiter.timer);
          signal?.removeEventListener('abort', abort);
        },
      };
      waiter.timer?.unref?.();
      this.waiters.set(created.id, waiter);
      signal?.addEventListener('abort', abort, { once: true });
      // The ledger write may have outlived the caller's signal before the listener was installed.
      if (signal?.aborted) abort();
    });
    options.listed?.();
    return answer;
  }

  /** Applies a client reply; stale revisions and kind mismatches are rejected. */
  async reply(requestId: string, revision: number, answer: PermissionAnswer): Promise<boolean> {
    const live = this.ledger.data.pendingConfirms.find((item) => item.id === requestId);
    if (!live) throw new ConfirmGone(requestId);
    if (live.revision !== revision)
      throw new ConflictError('The request changed. Refresh and answer the latest version.');
    if (live.kind === 'confirmation' && !('decision' in answer))
      throw new TypeError('Invalid data: this confirmation needs a decision.');
    if (live.kind === 'input' && !('answer' in answer) && !('skipped' in answer))
      throw new TypeError('Invalid data: this question needs a text answer.');
    return this.settle(live, answer);
  }

  /**
   * The user cut in with a message (a steer): it supersedes the task's human-in-the-loop pauses.
   * Pending requests resolve now — approvals declined, questions skipped — and while the message
   * is still undelivered, new ones resolve the same way without being raised. Pi delivers a steer
   * only after the current tool batch, so a later approval in that batch would otherwise hold
   * the message back.
   */
  async interject(taskId: string, undelivered: () => boolean): Promise<void> {
    this.interjections.set(taskId, undelivered);
    for (const request of this.forTask(taskId))
      await this.settle(request, supersededAnswer(request), 'cancelled');
  }

  /**
   * A session grant on `key` also answers the task's other confirmations already waiting on that
   * scope (parallel subagents often ask at once): each settles as `session`, as the grant would
   * have let it through had it been raised afterwards. One raised `ownAnswerOnly` keeps waiting.
   */
  async grantPending(taskId: string, key: string): Promise<void> {
    for (const request of this.forTask(taskId))
      if (
        request.kind === 'confirmation' &&
        grantKey(request.scope) === key &&
        !this.ownAnswerOnly.has(request.id)
      )
        await this.settle(request, { decision: 'session' });
  }

  private interjecting(taskId: string): boolean {
    if (this.interjections.get(taskId)?.()) return true;
    this.interjections.delete(taskId);
    return false;
  }

  private async settle(
    live: PermissionRequest,
    answer: PermissionAnswer,
    interruption?: 'cancelled',
  ): Promise<boolean> {
    await this.ledger.change((data) => {
      data.pendingConfirms = data.pendingConfirms.filter((item) => item.id !== live.id);
    });
    const waiter = this.takeWaiter(live.id, interruption ?? outcomeOf(answer));
    this.events.publish({
      taskId: live.taskId,
      runId: live.runId,
      executionId: live.executionId,
      type: 'confirm.resolved',
      data: { requestId: live.id, outcome: outcomeOf(answer) },
    });
    waiter?.resolve(answer);
    return waiter !== undefined;
  }

  /** Removes one aborted request and tells clients it was cancelled; no-op once it is gone. */
  private async withdraw(request: PermissionRequest): Promise<void> {
    if (!this.ledger.data.pendingConfirms.some((item) => item.id === request.id)) return;
    try {
      await this.ledger.change((data) => {
        data.pendingConfirms = data.pendingConfirms.filter((item) => item.id !== request.id);
      });
    } catch (error) {
      this.log.warn('Confirm cancel write failed.', {
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    this.events.publish({
      taskId: request.taskId,
      runId: request.runId,
      executionId: request.executionId,
      type: 'confirm.resolved',
      data: { requestId: request.id, outcome: 'cancelled' },
    });
  }

  /** Cancels every pending request of a run (stop/drain); late replies go `gone`. */
  async cancelRun(taskId: string, runId: string, reason = STOPPED_CONFIRM_MESSAGE): Promise<void> {
    let doomed: PermissionRequest[] = [];
    await this.ledger.change((data) => {
      // A request may still be queued for persistence before it registers its waiter. Select
      // inside the ledger queue so cancelling the run also includes those earlier writes.
      doomed = data.pendingConfirms.filter(
        (item) => item.taskId === taskId && item.runId === runId,
      );
      const ids = new Set(doomed.map((item) => item.id));
      data.pendingConfirms = data.pendingConfirms.filter((item) => !ids.has(item.id));
    });
    for (const request of doomed) {
      const waiter = this.takeWaiter(request.id, 'cancelled');
      this.events.publish({
        taskId: request.taskId,
        runId: request.runId,
        executionId: request.executionId,
        type: 'confirm.resolved',
        data: { requestId: request.id, outcome: 'cancelled' },
      });
      waiter?.reject(new Error(reason));
    }
  }

  /**
   * Drops every request the previous process raised and returns how many. Its waiter, and the tool
   * call awaiting the answer, ended with that process, so a reply could settle nothing; the run
   * that waited is interrupted (recovery.ts) and late replies go `gone`.
   */
  async recover(): Promise<number> {
    const dropped = this.ledger.data.pendingConfirms;
    if (!dropped.length) return 0;
    await this.ledger.change((data) => {
      data.pendingConfirms = [];
    });
    for (const request of dropped)
      this.events.publish({
        taskId: request.taskId,
        runId: request.runId,
        executionId: request.executionId,
        type: 'confirm.resolved',
        data: { requestId: request.id, outcome: 'cancelled' },
      });
    return dropped.length;
  }

  private takeWaiter(
    requestId: string,
    outcome: ReturnType<typeof outcomeOf> | 'cancelled' | 'expired',
  ): ConfirmWaiter | undefined {
    const waiter = this.waiters.get(requestId);
    this.waiters.delete(requestId);
    this.ownAnswerOnly.delete(requestId);
    if (!waiter) return;
    waiter.cleanup();
    const { kind, runId } = waiter.request;
    const observation = runObservation(this.telemetry, runId);
    if (!observation?.active('advanced')) return waiter;
    if (kind === 'confirmation') {
      if (outcome !== 'answered' && outcome !== 'skipped')
        observation.observe('confirmation_result', outcome);
    } else if (outcome !== 'once' && outcome !== 'session' && outcome !== 'declined') {
      observation.observe('input_result', outcome);
    }
    if (observation.active('performance'))
      observation.duration(
        kind === 'confirmation' ? 'confirmation_wait' : 'input_wait',
        Date.now() - Date.parse(waiter.request.createdAt),
      );
    return waiter;
  }

  private async expire(requestId: string): Promise<void> {
    const waiter = this.takeWaiter(requestId, 'expired');
    const live = this.ledger.data.pendingConfirms.find((item) => item.id === requestId);
    if (!live) return;
    try {
      await this.ledger.change((data) => {
        data.pendingConfirms = data.pendingConfirms.filter((item) => item.id !== requestId);
      });
    } catch (error) {
      this.log.warn('Confirm expiry write failed.', { error: errorMessage(error) });
    }
    this.events.publish({
      taskId: live.taskId,
      runId: live.runId,
      executionId: live.executionId,
      type: 'confirm.resolved',
      data: { requestId, outcome: 'expired' },
    });
    waiter?.reject(new Error('The request expired.'));
  }
}

export class ConfirmGone extends Error {
  constructor(readonly requestId: string) {
    super('The request is no longer pending.');
    this.name = 'ConfirmGone';
  }
}

/** Distributive draft: plain Omit would collapse the union to common keys. */
type DraftOf<T> = T extends unknown ? Omit<T, 'id' | 'revision' | 'createdAt'> : never;
export type PermissionRequestDraft = DraftOf<PermissionRequest>;

/** How a request resolves when the user's interjection supersedes it. */
function supersededAnswer(request: { kind: PermissionRequest['kind'] }): PermissionAnswer {
  if (request.kind === 'confirmation') return { decision: 'declined' };
  return { skipped: true };
}

function outcomeOf(answer: PermissionAnswer) {
  if ('decision' in answer) return answer.decision;
  if ('skipped' in answer) return 'skipped';
  return 'answered';
}

/** Read-only helper so tool proxies can name the scope they guard. */
export function describeScope(scope: GrantScope): string {
  return 'location' in scope ? `${scope.tool}:${scope.location}` : scope.tool;
}
