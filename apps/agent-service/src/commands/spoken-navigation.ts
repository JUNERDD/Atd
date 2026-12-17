import { rootExecutionId, type SpokenOpen, type VoiceNavigation } from '@atd/agent-contracts';
import type { Ledger } from '../ledger.js';
import type { SessionFactoryDeps } from '../pi-session.js';

interface Navigation {
  taskId: string;
  ledger: Ledger;
  claim: 'available' | 'checking' | 'claimed';
  verify: () => Promise<void>;
  settle: (shown: boolean) => void;
}

function matches(ledger: Ledger, taskId: string, runId: string, body: VoiceNavigation) {
  const run = ledger.task(taskId).runs.at(-1);
  return (
    run?.id === runId &&
    run.status === 'running' &&
    run.voice?.kind === 'call' &&
    run.voice.sessionId === body.sessionId &&
    run.voice.turnId === body.turnId &&
    run.operationId === body.operationId &&
    run.voiceOpen?.operationId === body.operationId
  );
}

/**
 * Service-scoped store of pending voice plugin window navigations. A page alone cannot advance
 * the task; a restart, expiry, cancel, task removal, or shutdown settles outstanding waiters.
 */
export class SpokenNavigationStore {
  private readonly pending = new Map<string, Navigation>();

  async answer(ledger: Ledger, taskId: string, runId: string, body: VoiceNavigation) {
    const nav = this.pending.get(runId);
    if (!nav || nav.ledger !== ledger || !matches(ledger, taskId, runId, body))
      return { ok: false };
    if (body.state === 'claim') {
      if (nav.claim !== 'available') return { ok: false };
      nav.claim = 'checking';
      try {
        await nav.verify();
        if (this.pending.get(runId) !== nav || !matches(ledger, taskId, runId, body))
          return { ok: false };
        nav.claim = 'claimed';
        return { ok: true };
      } catch {
        nav.settle(false);
        return { ok: false };
      }
    }
    if (nav.claim !== 'claimed') return { ok: false };
    nav.settle(body.state === 'shown');
    return { ok: true };
  }

  /** Wait only in the approved plugin run, never in the parent agent's tool call. */
  async show(
    { taskId, ctx, currentRunId }: SessionFactoryDeps,
    voiceOpen: SpokenOpen,
    verify: () => Promise<void>,
    signal: AbortSignal,
  ) {
    const runId = currentRunId();
    const { ledger, events } = ctx;
    signal.throwIfAborted();
    await ledger.change((data) => {
      const run = data.tasks.find((t) => t.id === taskId)?.runs.at(-1);
      if (
        run?.id !== runId ||
        run.status !== 'running' ||
        run.operationId !== voiceOpen.operationId ||
        run.voiceOpen ||
        this.pending.has(runId)
      )
        throw new Error('The original plugin request is no longer available.');
      run.voiceOpen = voiceOpen;
    });
    signal.throwIfAborted();
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const settle = (shown: boolean) => {
      this.pending.delete(runId);
      resolve(shown);
    };
    const cancel = () => settle(false);
    const timeout = setTimeout(cancel, 45_000);
    signal.addEventListener('abort', cancel, { once: true });
    this.pending.set(runId, { taskId, ledger, verify, settle, claim: 'available' });
    try {
      events.publish({
        taskId,
        runId,
        executionId: rootExecutionId(runId),
        type: 'run.status',
        data: { status: 'running', error: '', voiceOpen },
      });
      if (!(await promise))
        throw new Error('The plugin window could not be confirmed. No further steps were started.');
    } finally {
      this.pending.delete(runId);
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
    }
  }

  discardRun(runId: string): void {
    this.pending.get(runId)?.settle(false);
  }

  clearTask(taskId: string): void {
    for (const nav of this.pending.values()) if (nav.taskId === taskId) nav.settle(false);
  }

  clear(): void {
    for (const nav of this.pending.values()) nav.settle(false);
  }
}
