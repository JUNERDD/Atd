import type { InvalidateFrame } from '@atd/agent-contracts';

/** The client caches an invalidation can reload (`AgentRequests`). */
export interface InvalidationTargets {
  /** Reloads the command list from the service. */
  commands(): Promise<unknown>;
  /** Reloads the memory overview. */
  memory(): Promise<unknown>;
  /** Hands a task-scoped frame to the task cache. */
  task(frame: InvalidateFrame): Promise<void>;
}

/**
 * Reloads what another client changed; task-scoped frames go to the task cache. Every scope has a
 * case, so a scope added to the contract fails type checking here until it is routed.
 */
export async function routeInvalidation(
  frame: InvalidateFrame,
  targets: InvalidationTargets,
): Promise<void> {
  switch (frame.scope) {
    case 'commands':
      await targets.commands().catch(() => undefined);
      return;
    case 'memory':
      await targets.memory().catch(() => undefined);
      return;
    case 'task':
    case 'task.deleted':
      await targets.task(frame);
      return;
    // The native host reloads these itself (extensions, plugin consents, settings, providers,
    // apps and automations); no page shows widgets, only the shell reads task and plugin
    // notices, status items reach no page until plugin status rendering lands (plan T5.8), and
    // the add-on lists follow this frame through their own subscription (native-addons.ts). The
    // UI contributions and open plugin views have no reader yet (plan T5.4, T5.6). Plugin surface
    // channels and runtime-opened UI reach pages as service events (native-service.ts).
    case 'addons':
    case 'apps':
    case 'chromeSites':
    case 'automations':
    case 'widgets':
    case 'taskNotices':
    case 'pluginNotices':
    case 'statusItems':
    case 'extensions':
    case 'pluginConsents':
    case 'providers':
    case 'settings':
    case 'contributions':
    case 'pluginViews':
    case 'pluginSurfaces':
    case 'pluginOpen':
      return;
  }
}
