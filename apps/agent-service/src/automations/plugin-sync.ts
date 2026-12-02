import { isDeepStrictEqual } from 'node:util';
import { errorMessage } from '@atd/agent-contracts';
import type { Logger } from '../logging.js';
import { onPluginLifecycle } from '../plugins/lifecycle-events.js';
import { startCursor } from './due.js';
import type { PluginLayer } from './plugin-layer.js';
import { stateOf } from './records.js';
import type { AutomationStore } from './store.js';

/** Reads the automations the installed plugins contribute now (plugins/automations.ts). */
export type PluginAutomationReader = () => Promise<PluginLayer>;

export interface PluginSyncOptions {
  dataDir: string;
  store: AutomationStore;
  read: PluginAutomationReader;
  /** Cancels a run in progress, as deleting its automation does. */
  cancel: (taskId: string, runId: string) => Promise<unknown>;
  log: Logger;
  now: () => number;
}

/**
 * Keeps the store's plugin layer in step with the installed plugins: read before the service
 * settles what a previous process left running, and again after every plugin change (the plugin
 * routes call `PluginAutomations.refresh`; a change made elsewhere comes through the plugin
 * lifecycle). Rereads run one at a time, and one that fails keeps the layer that was listed.
 * An automation that left the layer stops being scheduled, with its settings and history kept.
 * One that comes back, or whose trigger its plugin changed, counts from now as one turned on does,
 * so it does not catch up on what it missed meanwhile. Removing a plugin is the exception: its
 * automations are forgotten (`forget`).
 */
export class PluginAutomations {
  private static readonly live = new Map<string, PluginAutomations>();
  private queue: Promise<void> = Promise.resolve();
  private loaded = false;
  private readonly unsubscribe: () => void;

  /** Rereads the plugin layer of the profile at `dataDir`; nothing when it has no automations. */
  static async refresh(dataDir: string): Promise<void> {
    await PluginAutomations.live.get(dataDir)?.refresh();
  }

  /** Reads the layer once, then follows plugin changes until `close`. */
  static async open(options: PluginSyncOptions): Promise<PluginAutomations> {
    const sync = new PluginAutomations(options);
    await sync.refresh();
    PluginAutomations.live.set(options.dataDir, sync);
    return sync;
  }

  private constructor(private readonly options: PluginSyncOptions) {
    // Not awaited: the change is stored already, and the plugin routes reread after it anyway.
    // Queued in order, so a reinstall's reread comes after the removal's forgetting.
    this.unsubscribe = onPluginLifecycle(options.dataDir, (event) => {
      if (event.type === 'removed') void this.forget(event.pluginId);
      void this.refresh();
    });
  }

  /** Rereads the layer after the rereads already queued; never rejects. */
  refresh(): Promise<void> {
    return this.enqueue(() => this.reload());
  }

  close(): void {
    this.unsubscribe();
    if (PluginAutomations.live.get(this.options.dataDir) === this)
      PluginAutomations.live.delete(this.options.dataDir);
  }

  private enqueue(step: () => Promise<void>): Promise<void> {
    const run = this.queue.then(step);
    this.queue = run;
    return run;
  }

  private async reload(): Promise<void> {
    const { store, log, now } = this.options;
    try {
      const layer = await this.options.read();
      // The first read keeps the cursors saved before the restart, so missed runs still count.
      const restart = this.loaded ? entered(store.pluginLayer, layer) : new Set<string>();
      this.loaded = true;
      const at = now();
      await store.setPluginLayer(layer, (draft) => {
        for (const automation of draft.definitions.automations)
          if (automation.enabled && restart.has(automation.id))
            startCursor(automation, stateOf(draft, automation.id), at);
      });
    } catch (error) {
      log.warn('Automations from plugins could not be read; the ones listed are kept.', {
        error: errorMessage(error),
      });
    }
  }

  /**
   * Forgets the automations of a removed plugin as deleting an automation does
   * (edits.ts `deleteAutomation`): runs in progress are cancelled, then the person's choices, run
   * history and notices go, so the plugin leaves nothing behind and a reinstall starts unset-up.
   * Folder watches, computer trials and memory consolidation, which a delete also stops, never
   * belong to a plugin automation. Runs are cancelled outside the store's queue, where their
   * settling writes; one that settles after the forgetting finds no history and records nothing.
   */
  private forget(pluginId: string): Promise<void> {
    return this.enqueue(async () => {
      const { store, cancel, log } = this.options;
      try {
        for (const id of store.setUpIds(pluginId))
          for (const run of store.data.state.automations[id]?.runs ?? [])
            if (run.outcome === 'running' && run.taskId && run.runId)
              await cancel(run.taskId, run.runId).catch(() => undefined);
        await store.forgetPlugin(pluginId);
      } catch (error) {
        log.warn('The automations of a removed plugin could not be forgotten.', {
          pluginId,
          error: errorMessage(error),
        });
      }
    });
  }
}

/** The plugin automations of `next` that `previous` did not list, or listed with another trigger. */
function entered(previous: PluginLayer, next: PluginLayer): Set<string> {
  const before = new Map(previous.map((source) => [source.id, source.trigger]));
  return new Set(
    next
      .filter((source) => !isDeepStrictEqual(before.get(source.id), source.trigger))
      .map((source) => source.id),
  );
}
