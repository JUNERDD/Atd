import path from 'node:path';
import type { RuntimeCallTarget } from '@atd/agent-contracts';
import { AuditWriter } from '../../audit.js';
import type { Logger } from '../../logging.js';
import { RuntimeFailure, type PluginRuntimes } from '../runtime/index.js';

/** How long one dispatched function may run before its caller stops waiting (`timeout`). */
const DISPATCH_TIMEOUT_MS = 10 * 60_000;

/** What started a dispatch: a command run, or one of the trigger sources (design §8). */
export type DispatchSource = 'command' | 'hotkey' | 'schedule' | 'event' | 'fileOpen';

export interface Dispatch {
  pluginId: string;
  /** An approved invocation is pinned to the code reviewed before a possibly slow startup. */
  approval?: { revision: string; revalidate: () => Promise<void> };
  /** The plugin item that asked for it (`command:<name>`, `trigger:<name>`), for the audit. */
  item: string;
  source: DispatchSource;
  target: RuntimeCallTarget;
  input: unknown;
  signal?: AbortSignal;
}

/** The dispatcher each profile's service serves, by dataDir (`PluginDispatcher.serve`). */
const served = new Map<string, PluginDispatcher>();

/**
 * Runs plugin functions on behalf of commands and triggers (plan T3.7, T3.8): a lease on the
 * plugin's current runtime for one call, released when it ends. Every dispatch is audited, one
 * JSONL line per dispatch in `<auditDir>/plugins/dispatch-<plugin>.jsonl` naming the item, its
 * source, the function and how it ended, never its input or answer. Failures reject with
 * `RuntimeFailure`, which routes answer through `answeringRuntimeFailures`.
 */
export class PluginDispatcher {
  private readonly writers = new Map<string, AuditWriter>();

  constructor(private readonly deps: { runtimes: PluginRuntimes; auditDir: string; log: Logger }) {}

  /**
   * Makes `dispatcher` the one the profile at `dataDir` dispatches through, for owners the
   * service does not hand it to (the command run route, like `PluginHost.for`); answers the
   * withdrawal, which the service's stop calls.
   */
  static serve(dataDir: string, dispatcher: PluginDispatcher): () => void {
    served.set(dataDir, dispatcher);
    return () => {
      if (served.get(dataDir) === dispatcher) served.delete(dataDir);
    };
  }

  /** The profile's dispatcher; without a running service's, plugin functions cannot run. */
  static for(dataDir: string): PluginDispatcher {
    const dispatcher = served.get(dataDir);
    if (!dispatcher)
      throw new RuntimeFailure('runtime_unavailable', 'Plugin runtimes are not running.');
    return dispatcher;
  }

  async run(dispatch: Dispatch): Promise<unknown> {
    const started = Date.now();
    let outcome = 'ok';
    try {
      dispatch.signal?.throwIfAborted();
      const lease = await this.deps.runtimes.acquire({
        pluginId: dispatch.pluginId,
        ...(dispatch.approval ? { revision: dispatch.approval.revision } : {}),
      });
      try {
        if (dispatch.approval) {
          if (lease.revision !== dispatch.approval.revision)
            throw new Error('The plugin version changed.');
          await dispatch.approval.revalidate();
        }
        dispatch.signal?.throwIfAborted();
        return await lease.call(dispatch.target, dispatch.input, {
          timeoutMs: DISPATCH_TIMEOUT_MS,
          ...(dispatch.signal ? { signal: dispatch.signal } : {}),
        });
      } finally {
        lease.release();
      }
    } catch (error) {
      outcome = error instanceof RuntimeFailure ? error.code : 'error';
      throw error;
    } finally {
      this.audit(dispatch.pluginId, {
        item: dispatch.item,
        source: dispatch.source,
        fn: dispatch.target.name,
        target: dispatch.target.kind,
        outcome,
        durationMs: Date.now() - started,
      });
    }
  }

  /** Records a dispatch that was refused before it reached the runtime (a wrong file, a gone item). */
  refused(dispatch: Omit<Dispatch, 'input' | 'signal'>, reason: string): void {
    this.audit(dispatch.pluginId, {
      item: dispatch.item,
      source: dispatch.source,
      fn: dispatch.target.name,
      target: dispatch.target.kind,
      outcome: 'refused',
      reason: reason.slice(0, 500),
    });
  }

  /** Resolves once every line appended so far is written. */
  async flush(): Promise<void> {
    await Promise.all([...this.writers.values()].map((writer) => writer.flush()));
  }

  private audit(pluginId: string, entry: Record<string, unknown>): void {
    let writer = this.writers.get(pluginId);
    if (!writer) {
      const file = `dispatch-${encodeURIComponent(pluginId)}.jsonl`;
      writer = new AuditWriter(path.join(this.deps.auditDir, 'plugins', file), this.deps.log);
      this.writers.set(pluginId, writer);
    }
    writer.append({ pluginId, ...entry });
  }
}
