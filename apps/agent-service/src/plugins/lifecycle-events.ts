import type { ReviewedScope } from '@atd/plugin-kit';
import type { Logger } from '../logging.js';

/**
 * Plugin lifecycle changes the plugin host announces once the change is stored: a plugin turned
 * on or off, an installed plugin removed (its records, state, data and secrets are gone), a review
 * accepted (its whole current scope may now run), a bundle installed (a new plugin, or a new
 * revision of an installed one whose components may have changed), and its runtime's resident
 * grant given or withdrawn. Owners of per-plugin state outside the plugin store (capability calls
 * and consents, status items, resources, runtimes, triggers) subscribe to clean up or follow.
 */
export type PluginLifecycleEvent =
  | { type: 'enabled'; pluginId: string }
  | { type: 'disabled'; pluginId: string }
  | { type: 'removed'; pluginId: string }
  | { type: 'reviewAccepted'; pluginId: string; scope: ReviewedScope }
  | { type: 'installed'; pluginId: string }
  | { type: 'residentGrant'; pluginId: string; granted: boolean };

export type PluginLifecycleListener = (event: PluginLifecycleEvent) => void | Promise<void>;

/**
 * Listeners per profile (dataDir). They outlive a profile's plugin host, which is created lazily
 * and recreated after a stop, so the service can subscribe before the host exists.
 */
const listeners = new Map<string, Set<PluginLifecycleListener>>();

/** Subscribes to the plugin lifecycle of the profile at `dataDir`; answers the unsubscribe. */
export function onPluginLifecycle(dataDir: string, listener: PluginLifecycleListener): () => void {
  const set = listeners.get(dataDir) ?? new Set<PluginLifecycleListener>();
  listeners.set(dataDir, set);
  set.add(listener);
  return () => {
    set.delete(listener);
    if (!set.size) listeners.delete(dataDir);
  };
}

/**
 * Tells every listener of `dataDir`, in subscription order, and waits for them. A listener that
 * fails is logged: the change it follows is already stored and is never undone by it.
 */
export async function emitPluginLifecycle(
  dataDir: string,
  event: PluginLifecycleEvent,
  log: Logger,
): Promise<void> {
  for (const listener of listeners.get(dataDir) ?? []) {
    try {
      await listener(event);
    } catch (error) {
      log.warn('A plugin lifecycle listener failed.', {
        event: event.type,
        pluginId: event.pluginId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
