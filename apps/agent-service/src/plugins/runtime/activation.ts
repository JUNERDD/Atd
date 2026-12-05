import { isPluginHookEvent } from '@atd/agent-contracts';
import type { Logger } from '../../logging.js';
import type { PluginLifecycleEvent } from '../lifecycle-events.js';
import { toRuntimeFailure, type RuntimeLease } from './instance.js';
import type { RuntimeManager } from './manager.js';
import type { RuntimeSpec } from './source.js';
import { RuntimeSpecs } from './specs.js';

interface OpenRun {
  /** The revisions current at the run's start, which its frozen snapshot names. */
  revisions: Set<string>;
  leases: RuntimeLease[];
}

/**
 * Whether a run's start warms the runtime (C35): it asks for it (`onRun`), or it declares plugin
 * tools or hooks on events this build dispatches, which the run's agent waits on under a deadline
 * that a cold start would spend. The run freezes its hooks and tools while it is prepared, so this
 * is read from the revision's declarations: a plugin whose hook and tool items are all switched
 * off, or whose hooks are all in the wrong mode, is warmed too and only idles.
 */
function warmsForRun(spec: RuntimeSpec): boolean {
  if (spec.activation.includes('onRun') || spec.declared.tools.size) return true;
  return [...spec.declared.hooks].some(isPluginHookEvent);
}

/**
 * When runtimes start and stop besides their consumers' leases: a run's start warms the runtimes
 * it may wait on (`warmsForRun`) while the run is prepared, and holds them until the run ends; a
 * read of the installed plugins (service start, a plugin change) brings the processes in line with
 * it (residents started, blocked or replaced revisions stopped, changed trust enforced); and the
 * plugin lifecycle stops what was turned off or removed.
 */
export class RuntimeActivation {
  private readonly runs = new Map<string, OpenRun>();
  /**
   * Residents the user stopped (C24), by plugin, with the revision that was stopped: syncs leave
   * them stopped until Restart (`resume`), a new revision, a grant change (the plugin is seen
   * not resident) or the next service start (this map is not persisted).
   */
  private readonly stopped = new Map<string, string>();
  /** Serializes syncs so their stops and starts never interleave. */
  private syncing: Promise<void> = Promise.resolve();

  constructor(
    private readonly manager: RuntimeManager,
    private readonly log: Logger,
  ) {
    manager.held = () => [...this.runs.values()].flatMap((run) => [...run.revisions]);
  }

  /**
   * At the start of a run that may use plugins, in parallel with its preparation (which freezes
   * the same current revisions): remembers them for the run and warms the runtimes it may wait on
   * (`warmsForRun`). A blocked plugin, or one whose trusted code changed, is not started. Never
   * throws; a runtime that cannot start fails its first use.
   */
  onRun(runId: string): void {
    const run: OpenRun = { revisions: new Set(), leases: [] };
    this.runs.set(runId, run);
    void this.manager.specs.read().then(
      (specs) => {
        if (this.runs.get(runId) !== run) return;
        for (const spec of specs) {
          run.revisions.add(RuntimeSpecs.key(spec));
          if (spec.blocked === null && warmsForRun(spec)) void this.warm(runId, run, spec);
        }
      },
      (error: unknown) =>
        this.log.warn('Plugin runtimes could not be read for a run.', {
          error: toRuntimeFailure(error).message,
        }),
    );
  }

  /** Holds `spec`'s runtime for the run once it started; never rejects. */
  private async warm(runId: string, run: OpenRun, spec: RuntimeSpec): Promise<void> {
    try {
      // `changed` trust never starts (manager.ts); skipping it saves a refused start per run.
      if ((await this.manager.trust.state(spec)) === 'changed') return;
      const lease = await this.manager.acquire(spec.pluginId, spec.revision);
      if (this.runs.get(runId) === run) run.leases.push(lease);
      else lease.release();
    } catch (error) {
      this.log.debug('A plugin runtime did not warm up for a run.', {
        pluginId: spec.pluginId,
        error: toRuntimeFailure(error).message,
      });
    }
  }

  /** When the run ends, however it ended: its warm-up leases and revisions are let go. */
  endRun(runId: string): void {
    const run = this.runs.get(runId);
    if (!run) return;
    this.runs.delete(runId);
    for (const lease of run.leases) lease.release();
    this.manager.pruneSpecs();
  }

  /**
   * Re-reads the installed plugins and brings the processes in line: a replaced revision's
   * unleased processes stop; blocked plugins stop; trusted
   * processes whose trust no longer holds stop; residents start. `pluginId` narrows the plugins
   * whose processes are touched.
   */
  sync(pluginId?: string): Promise<void> {
    // Never rejects: callers fire it and forget, and a failed sync changes nothing.
    this.syncing = this.syncing
      .then(() => this.apply(pluginId))
      .catch((error: unknown) => {
        this.log.warn('Plugin runtimes could not follow a plugin change.', {
          error: toRuntimeFailure(error).message,
        });
      });
    return this.syncing;
  }

  /**
   * Stops the plugin's processes now because the user asked (C24): requests in flight fail
   * `cancelled`, and the runtime starts again on its next use. A resident stays stopped across
   * syncs until `resume` or one of the changes `stopped` names.
   */
  async stop(spec: RuntimeSpec): Promise<void> {
    if (spec.resident) this.stopped.set(spec.pluginId, spec.revision);
    for (const instance of this.manager.instances(spec.pluginId))
      instance.cancelRequests('The plugin runtime was stopped.');
    await this.manager.stop(spec.pluginId, 'user');
  }

  /** Lets syncs start a resident the user stopped again (Restart). */
  resume(pluginId: string): void {
    this.stopped.delete(pluginId);
  }

  /** Follows the plugin lifecycle (plugins/lifecycle-events.ts). */
  async lifecycle(event: PluginLifecycleEvent): Promise<void> {
    const { pluginId } = event;
    if (event.type === 'disabled') {
      this.manager.specs.block(pluginId, 'The plugin is turned off.');
      await this.manager.stop(pluginId, 'disabled');
    } else if (event.type === 'removed') {
      await this.manager.stop(pluginId, 'removed');
      await this.manager.trust.withdraw(pluginId);
      this.manager.forget(pluginId);
      this.stopped.delete(pluginId);
    } else {
      // A grant change ends a user's stop of the resident (C24).
      if (event.type === 'residentGrant') this.stopped.delete(pluginId);
      this.manager.reset(pluginId);
      await this.sync(pluginId);
    }
  }

  private async apply(only: string | undefined): Promise<void> {
    const specs = await this.manager.specs.read();
    const current = new Set(specs.map((spec) => spec.pluginId));
    for (const spec of specs) {
      const { pluginId } = spec;
      if (only !== undefined && pluginId !== only) continue;
      if (spec.blocked !== null) await this.manager.stop(pluginId, 'disabled');
      else {
        await this.manager.enforceTrust(pluginId);
        this.manager.settle(pluginId);
        if (!this.heldStopped(spec)) await this.manager.ensureResident(pluginId);
      }
    }
    // A plugin whose runtime went away (uninstalled elsewhere, or a revision without one).
    for (const pluginId of this.manager.known())
      if ((only === undefined || pluginId === only) && !current.has(pluginId))
        await this.manager.stop(pluginId, 'removed');
  }

  /** Whether the user's stop still holds for `spec`; a new revision or grant change ends it. */
  private heldStopped(spec: RuntimeSpec): boolean {
    const revision = this.stopped.get(spec.pluginId);
    if (revision === undefined) return false;
    if (revision === spec.revision && spec.resident) return true;
    this.stopped.delete(spec.pluginId);
    return false;
  }
}
