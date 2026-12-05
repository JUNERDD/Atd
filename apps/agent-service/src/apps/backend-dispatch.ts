import type { RuntimeShutdownReason, WidgetFamily } from '@atd/agent-contracts';
import type { PluginPermissionSource } from '../capabilities/index.js';
import type { AppDirectory } from './directory.js';
import { backendUnavailable } from './errors.js';
import type { AppBackendPort } from './plugin/backend-port.js';

export interface AppBackendDispatchDeps {
  directory: Pick<AppDirectory, 'entry'>;
  /** The legacy backends (backend-manager.ts), for apps that have not migrated. */
  legacy: AppBackendPort;
  /**
   * The backends of migrated apps (`createPluginAppBackends`). Created with the service, not on
   * first use: while it is open, prompts and runtime status name app plugins by the app's name.
   */
  plugin: AppBackendPort;
  /** Authorization's view of installed plugins, which says whether an app's plugin is on. */
  permissions: PluginPermissionSource;
}

/**
 * The one backend port of the apps module (C38 §7): each call goes to the backends of the kind
 * of app it names, a migrated app's to the plugin runtime, any other app's (an id no app has
 * included) to the legacy backends, so routes, the agent's tool and widgets never choose.
 *
 * A migrated app whose plugin the user turned off (the plugin switch in Settings › Extensions)
 * starts no backend: `ensure`, `call` and `render` refuse with `app_backend_unavailable` and a
 * message that says how to turn it on. Its window still opens (`runtime` does not come here), so
 * the page can show that error from its first api call, and an event stream stays subscribed,
 * receiving nothing until the app runs again. Stopping and forgetting always pass through.
 */
export class AppBackendDispatch implements AppBackendPort {
  constructor(private readonly deps: AppBackendDispatchDeps) {}

  async ensure(appId: string): Promise<unknown> {
    return this.running(appId).ensure(appId);
  }

  async call(
    appId: string,
    name: string,
    input: unknown,
    options: { signal?: AbortSignal; onChunk?: (data: unknown) => void },
  ): Promise<unknown> {
    return this.running(appId).call(appId, name, input, options);
  }

  async render(appId: string, widgetId: string, family: WidgetFamily): Promise<unknown> {
    return this.running(appId).render(appId, widgetId, family);
  }

  async stop(appId: string, reason?: RuntimeShutdownReason): Promise<void> {
    await this.portOf(appId).stop(appId, reason);
  }

  async forget(appId: string): Promise<void> {
    await this.portOf(appId).forget(appId);
  }

  async stopAll(): Promise<void> {
    await Promise.all([this.deps.legacy.stopAll(), this.deps.plugin.stopAll()]);
  }

  subscribe(appId: string, listener: (channel: string, data: unknown) => void): () => void {
    return this.portOf(appId).subscribe(appId, listener);
  }

  /** The backends of the app's kind, whether or not it may run now. */
  private portOf(appId: string): AppBackendPort {
    return this.deps.directory.entry(appId)?.kind === 'plugin'
      ? this.deps.plugin
      : this.deps.legacy;
  }

  /** The port that starts the app's backend; throws for a migrated app whose plugin is off. */
  private running(appId: string): AppBackendPort {
    const entry = this.deps.directory.entry(appId);
    if (entry?.kind !== 'plugin') return this.deps.legacy;
    const view = this.deps.permissions.view(appId);
    if (!view)
      throw backendUnavailable(`${entry.app.name} is not installed as a plugin right now.`);
    if (!view.enabled)
      throw backendUnavailable(
        `${entry.app.name} is turned off. Turn it on in Settings › Extensions to use it.`,
      );
    return this.deps.plugin;
  }
}
