import {
  errorMessage,
  PLUGIN_HOOK_DECISION,
  PLUGIN_HOOK_EVENT_SPECS,
  PLUGIN_HOOK_MAX_DEADLINE_MS,
  PLUGIN_HOOK_OBSERVE_LIMIT_MS,
  PLUGIN_HOOK_PAUSE_AFTER_TIMEOUTS,
  type PluginEffect,
  type PluginHookAudit,
} from '@atd/agent-contracts';
import type { Logger } from '../../logging.js';
import { RuntimeFailure, type PluginRuntimes, type RuntimeLease } from '../runtime/index.js';
import { effectRecord, type AppendEffect, type EffectCall } from './effects.js';
import type { FrozenHook } from './frozen-set.js';

/**
 * Runs one session's plugin hooks (design §5, D8). A policy hook is awaited under its event's
 * deadline, which also covers starting its runtime; an observe hook runs detached and the run
 * never waits for it. Answers are untrusted until the caller's check accepts them. A hook whose
 * plugin was turned off during the run is skipped (its runtime is blocked); any other failure,
 * a late answer or an answer the check rejects fails the hook, and its caller applies the event's
 * failure default. Three consecutive timeouts of one plugin's hooks pause all of them for the rest
 * of the session: the person gets a notice and the transcript a `paused` effect. Every effect and
 * failure is audited as `plugin-hook`.
 */

/** What running a session's hooks needs. */
export interface HookHost {
  taskId: string;
  runId: () => string;
  executionId: () => string;
  runtimes: PluginRuntimes;
  audit: (entry: Record<string, unknown>) => void;
  /** Writes an effect entry into this session. */
  appendEffect: AppendEffect;
  /** Tells the person the plugin's hooks were paused; never throws. */
  notifyPaused: (hook: FrozenHook) => void;
  log: Logger;
}

/** How one policy hook ended: an accepted answer (null for no change), a failure, or skipped. */
export type HookAnswer<T> =
  | { kind: 'answer'; value: T | null }
  | { kind: 'failed'; code: string }
  | { kind: 'skipped' };

/** The call an effect or failure is about, for the audit and the effect line. */
export interface HookCall extends EffectCall {
  tool?: string;
}

/** Resolves with the lease, or rejects once `signal` aborts; a lease that comes later is let go. */
function acquireWithin(
  runtimes: PluginRuntimes,
  hook: FrozenHook,
  signal: AbortSignal,
): Promise<RuntimeLease> {
  const acquiring = runtimes.acquire({ pluginId: hook.pluginId, revision: hook.revision });
  return new Promise((resolve, reject) => {
    const abort = () => {
      reject(
        new RuntimeFailure('cancelled', 'The hook ran out of time while its runtime started.'),
      );
      acquiring.then(
        (lease) => lease.release(),
        () => undefined,
      );
    };
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    acquiring.then(
      (lease) => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) lease.release();
        else resolve(lease);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/**
 * Runs one observe subscription; the run never waits for it, and its failure is only logged.
 * Also the run's `run.end`, which no session dispatcher runs (plugins/hooks/run-end.ts).
 */
export async function observeHook(
  host: Pick<HookHost, 'taskId' | 'runtimes' | 'log'>,
  hook: FrozenHook,
  payload: object,
): Promise<void> {
  let lease: RuntimeLease | undefined;
  try {
    lease = await host.runtimes.acquire({ pluginId: hook.pluginId, revision: hook.revision });
    await lease.hook(hook.event, 'observe', payload, { timeoutMs: PLUGIN_HOOK_OBSERVE_LIMIT_MS });
  } catch (error) {
    host.log.debug('A plugin observe hook failed; the run is unaffected.', {
      taskId: host.taskId,
      pluginId: hook.pluginId,
      event: hook.event,
      error: errorMessage(error),
    });
  } finally {
    lease?.release();
  }
}

export class HookDispatcher {
  /** Consecutive timeouts by plugin id; any answer resets its count. */
  private readonly timeouts = new Map<string, number>();
  private readonly paused = new Set<string>();

  constructor(private readonly host: HookHost) {}

  /**
   * Runs `hook` (a policy subscription) with `payload`. `signal` is the run's (Pi's `ctx.signal`):
   * a stopped run cancels the hook like a deadline, but never counts toward a pause.
   */
  async policy<T>(
    hook: FrozenHook,
    payload: object,
    check: (value: unknown) => value is T,
    call: HookCall = {},
    signal?: AbortSignal,
  ): Promise<HookAnswer<T>> {
    if (this.paused.has(hook.pluginId)) return { kind: 'skipped' };
    const spec = PLUGIN_HOOK_EVENT_SPECS[hook.event];
    const deadlineMs = Math.min(
      spec.deadlineMs ?? PLUGIN_HOOK_MAX_DEADLINE_MS,
      PLUGIN_HOOK_MAX_DEADLINE_MS,
    );
    const started = Date.now();
    const deadline = AbortSignal.timeout(deadlineMs);
    const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let lease: RuntimeLease | undefined;
    try {
      lease = await acquireWithin(this.host.runtimes, hook, bounded);
      if (spec.trustedOnly && lease.tier !== 'trusted') {
        this.audit(hook, call, { failure: 'untrusted' });
        return { kind: 'skipped' };
      }
      const timeoutMs = Math.max(1, deadlineMs - (Date.now() - started));
      const answer = await lease.hook(hook.event, 'policy', payload, {
        ...(signal ? { signal } : {}),
        timeoutMs,
      });
      this.timeouts.delete(hook.pluginId);
      if (answer === null || answer === undefined) return { kind: 'answer', value: null };
      if (check(answer)) return { kind: 'answer', value: answer };
      return this.fail(hook, call, 'bad_response');
    } catch (error) {
      const code =
        deadline.aborted && !signal?.aborted
          ? 'timeout'
          : error instanceof RuntimeFailure
            ? error.code
            : 'hook_error';
      // Turned off, unreviewed or removed during the run: its hooks no longer run (D8).
      if (code === 'runtime_blocked') return { kind: 'skipped' };
      if (code !== 'timeout' && code !== 'cancelled') this.timeouts.delete(hook.pluginId);
      const outcome = this.fail(hook, call, code, errorMessage(error));
      if (code === 'timeout') this.noteTimeout(hook);
      return outcome;
    } finally {
      lease?.release();
    }
  }

  /** Runs observe subscriptions detached; their answers and failures never reach the run. */
  observe(hooks: readonly FrozenHook[], payload: object): void {
    for (const hook of hooks) {
      if (this.paused.has(hook.pluginId)) continue;
      void observeHook(this.host, hook, payload);
    }
  }

  /** Records what `hook` did: an effect entry in the session and a `plugin-hook` audit line. */
  effect(
    hook: FrozenHook,
    effect: PluginEffect,
    call: HookCall = {},
    reason?: string,
    enforcedAs?: 'block',
  ): void {
    this.host.appendEffect(effectRecord(hook, effect, call, reason));
    this.audit(hook, call, {
      effect,
      ...(reason ? { reason } : {}),
      ...(enforcedAs ? { enforcedAs } : {}),
    });
  }

  /** Fails `hook` (audited and logged); its caller applies the event's failure default. */
  fail(hook: FrozenHook, call: HookCall, code: string, detail?: string): HookAnswer<never> {
    this.audit(hook, call, { failure: code });
    this.host.log.warn('A plugin hook failed; the failure default of its event applies.', {
      taskId: this.host.taskId,
      pluginId: hook.pluginId,
      event: hook.event,
      code,
      ...(detail ? { error: detail } : {}),
    });
    return { kind: 'failed', code };
  }

  private noteTimeout(hook: FrozenHook): void {
    const count = (this.timeouts.get(hook.pluginId) ?? 0) + 1;
    this.timeouts.set(hook.pluginId, count);
    if (count < PLUGIN_HOOK_PAUSE_AFTER_TIMEOUTS || this.paused.has(hook.pluginId)) return;
    this.paused.add(hook.pluginId);
    this.effect(hook, 'paused');
    this.host.notifyPaused(hook);
  }

  private audit(hook: FrozenHook, call: HookCall, fields: Partial<PluginHookAudit>): void {
    const entry: PluginHookAudit = {
      decision: PLUGIN_HOOK_DECISION,
      taskId: this.host.taskId,
      runId: this.host.runId(),
      executionId: this.host.executionId(),
      pluginId: hook.pluginId,
      event: hook.event,
      ...(call.toolCallId === undefined ? {} : { toolCallId: call.toolCallId }),
      ...(call.parentToolCallId === undefined ? {} : { parentToolCallId: call.parentToolCallId }),
      ...(call.tool === undefined ? {} : { tool: call.tool }),
      ...fields,
    };
    this.host.audit(entry);
  }
}
