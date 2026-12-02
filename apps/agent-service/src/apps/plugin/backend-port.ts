import type { RuntimeShutdownReason, WidgetFamily } from '@atd/agent-contracts';

/**
 * What the apps module needs of an app's backend, whoever runs it: the legacy `AppBackends`
 * (backend-manager.ts) for an app that has not migrated, the plugin runtime manager for one that
 * became a plugin. Routes, the `app` tool, widgets and the lifecycle use only this, so each can
 * dispatch per app. Errors are the apps feature's (`AppFailure`, apps/errors.ts) either way.
 */
export interface AppBackendPort {
  /**
   * Starts the backend of the app's current build when it is not running (a running backend of an
   * older build is stopped first) and resolves once it is ready for calls. Rejects with
   * `app_backend_unavailable` when it cannot start. The value it resolves with is not part of the
   * port: callers only wait for it.
   */
  ensure(appId: string): Promise<unknown>;
  /**
   * Runs one api function of the backend (started when needed). Non-streaming calls time out;
   * streaming ones (`onChunk`) run until they end or `signal` aborts.
   */
  call(
    appId: string,
    name: string,
    input: unknown,
    options: { signal?: AbortSignal; onChunk?: (data: unknown) => void },
  ): Promise<unknown>;
  /** Renders one widget family (a `WidgetTimeline` once validated); starts the backend if needed. */
  render(appId: string, widgetId: string, family: WidgetFamily): Promise<unknown>;
  /** Stops the app's backend, if any; the next call starts it again. */
  stop(appId: string, reason?: RuntimeShutdownReason): Promise<void>;
  /** Stops the backend and forgets the app (deleted, or its data cleared). */
  forget(appId: string): Promise<void>;
  /** Stops every backend for a stopping service; nothing starts afterwards. */
  stopAll(): Promise<void>;
  /** Receives what the backend publishes with `ctx.events.publish`; answers the unsubscribe. */
  subscribe(appId: string, listener: (channel: string, data: unknown) => void): () => void;
}
