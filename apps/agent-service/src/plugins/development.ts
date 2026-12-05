import { watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { errorMessage, type PluginDevelopment } from '@atd/agent-contracts';
import { invalidateOffRoute } from '../invalidate.js';
import type { Logger } from '../logging.js';
import { registerDevelopmentRoutes } from './development-routes.js';
import {
  isLocal,
  readFollowed,
  serveDevelopmentState,
  writeFollowed,
  type LocalPlugin,
} from './development-state.js';
import { followPluginChange } from './follow-change.js';
import { PluginHost } from './host.js';
import { onPluginLifecycle } from './lifecycle-events.js';
import { collectRenderedSkills } from './rendered.js';
import { checkedPreview, translate } from './routes.js';

/** Changes this close together reinstall once, after the last of them. */
const DEBOUNCE_MS = 500;

type Failure = NonNullable<PluginDevelopment['failure']>;

/** Changes that never reinstall: version control and Finder bookkeeping. */
function ignored(file: string): boolean {
  const parts = file.split(path.sep);
  return parts.includes('.git') || parts.at(-1) === '.DS_Store';
}

/**
 * Development mode (plan T3.9, C23, C27): a plugin installed from a local folder can follow it.
 * While it follows, the folder is watched, and a change reinstalls it through `PluginHost.install`
 * as a new revision after a short quiet period, so its runtime restarts on the new revision and
 * everything that lists its content follows like after any update (`installed`). Installing only
 * copies files; the author's own tools build the plugin. A reinstall that fails keeps the running
 * revision and records the failure until a later one succeeds. The switch is stored and watching
 * starts again with the service; reinstalls are one at a time per plugin, and changes during one
 * reinstall once more after it.
 */
export class PluginDevelopmentMode {
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly failures = new Map<string, Failure>();
  private readonly running = new Map<string, Promise<void>>();
  /** Watching the stored followers again once the service listens; closing waits for it. */
  private resuming: Promise<void> = Promise.resolve();
  private readonly again = new Set<string>();
  private app: FastifyInstance | null = null;

  constructor(private readonly deps: { dataDir: string; log: Logger }) {}

  state(pluginId: string): PluginDevelopment['state'] {
    if (this.running.has(pluginId)) return 'reinstalling';
    return this.watchers.has(pluginId) ? 'watching' : 'idle';
  }

  failure(pluginId: string): Failure | undefined {
    return this.failures.get(pluginId);
  }

  /** Turns following on or off for an installed local-folder plugin and stores the switch. */
  async setFollow(plugin: LocalPlugin, follow: boolean): Promise<void> {
    const followed = await readFollowed(this.deps.dataDir);
    if (follow) followed.add(plugin.id);
    else followed.delete(plugin.id);
    await writeFollowed(this.deps.dataDir, followed);
    if (follow) this.watch(plugin);
    else this.unwatch(plugin.id);
    this.announce();
  }

  /**
   * Reinstalls the plugin from its folder now and settles once the attempt did, whatever its
   * outcome (the outcome is `failure`). One already running is followed by one more.
   */
  reinstall(pluginId: string): Promise<void> {
    const current = this.running.get(pluginId);
    if (current) {
      this.again.add(pluginId);
      return current;
    }
    const attempt = this.attempt(pluginId).finally(() => {
      this.running.delete(pluginId);
      this.announce();
      if (this.again.delete(pluginId)) void this.reinstall(pluginId);
    });
    this.running.set(pluginId, attempt);
    this.announce();
    return attempt;
  }

  /** Settles once no reinstall of the plugin runs, the one queued behind the current included. */
  async idle(pluginId: string): Promise<void> {
    for (let current = this.running.get(pluginId); current; current = this.running.get(pluginId))
      await current;
  }

  serve(app: FastifyInstance): void {
    this.app = app;
    registerDevelopmentRoutes(app, this, this.deps);
    const stopState = serveDevelopmentState(this.deps.dataDir, this);
    const stopLifecycle = onPluginLifecycle(this.deps.dataDir, async (event) => {
      if (event.type !== 'removed') return;
      this.unwatch(event.pluginId);
      this.failures.delete(event.pluginId);
      const followed = await readFollowed(this.deps.dataDir);
      if (followed.delete(event.pluginId)) await writeFollowed(this.deps.dataDir, followed);
    });
    app.addHook('onListen', async () => {
      this.resuming = this.resume().catch((error: unknown) =>
        this.deps.log.warn('Plugin development mode could not resume watching.', {
          error: errorMessage(error),
        }),
      );
    });
    app.addHook('onClose', async () => {
      stopLifecycle();
      stopState();
      await this.resuming;
      // Deleting the entry being visited is safe while iterating a Map.
      for (const pluginId of this.watchers.keys()) this.unwatch(pluginId);
      await Promise.allSettled(this.running.values());
    });
  }

  /** Watches the stored followers that are still installed from a local folder. */
  private async resume(): Promise<void> {
    const followed = await readFollowed(this.deps.dataDir);
    if (!followed.size) return;
    const host = await PluginHost.for(this.deps.dataDir, this.deps.log);
    for (const plugin of await host.installer.list())
      if (followed.has(plugin.id) && isLocal(plugin)) this.watch(plugin);
  }

  private async attempt(pluginId: string): Promise<void> {
    const host = await PluginHost.for(this.deps.dataDir, this.deps.log);
    const installed = (await host.installer.list()).find((plugin) => plugin.id === pluginId);
    if (installed?.source.kind !== 'local') return;
    try {
      const preview = await checkedPreview(host.installer.previewUpdate(pluginId));
      if (preview.plugin.manifest.name !== pluginId)
        throw new TypeError(
          `The folder now holds the plugin "${preview.plugin.manifest.name}", not "${pluginId}".`,
        );
      await host
        .install(preview.previewId)
        .catch((error: unknown) => translate(error, 'The plugin could not be installed'));
      this.failures.delete(pluginId);
      await followPluginChange(this.deps.dataDir);
      await collectRenderedSkills(host);
    } catch (error) {
      this.failures.set(pluginId, {
        message: errorMessage(error).slice(0, 4000),
        at: new Date().toISOString(),
        keptRevision: installed.revision,
      });
      this.deps.log.warn('A plugin did not reinstall from its folder; its last revision runs.', {
        pluginId,
        error: errorMessage(error),
      });
    }
  }

  private watch(plugin: LocalPlugin): void {
    const pluginId = plugin.id;
    this.unwatch(pluginId);
    const lost = (error: unknown) => {
      this.unwatch(pluginId);
      this.failures.set(pluginId, {
        message: `The folder is no longer watched: ${errorMessage(error)}`.slice(0, 4000),
        at: new Date().toISOString(),
        keptRevision: plugin.revision,
      });
      this.announce();
    };
    try {
      const watcher = watch(plugin.source.path, { recursive: true }, (_event, file) => {
        if (file && ignored(file)) return;
        clearTimeout(this.timers.get(pluginId));
        const timer = setTimeout(() => {
          this.timers.delete(pluginId);
          void this.reinstall(pluginId);
        }, DEBOUNCE_MS);
        timer.unref();
        this.timers.set(pluginId, timer);
      });
      watcher.on('error', lost);
      this.watchers.set(pluginId, watcher);
    } catch (error) {
      lost(error);
    }
  }

  private unwatch(pluginId: string): void {
    this.watchers.get(pluginId)?.close();
    this.watchers.delete(pluginId);
    clearTimeout(this.timers.get(pluginId));
    this.timers.delete(pluginId);
  }

  /** Off-route state changes reach the renderer like plugin writes (`extensions`). */
  private announce(): void {
    if (this.app) invalidateOffRoute(this.app, { type: 'invalidate', scope: 'extensions' });
  }
}
