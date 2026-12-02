import type { CapabilityLayer } from '../capabilities/index.js';
import type { PluginNotices } from '../capabilities/modules/notifications.js';
import type { StatusItems } from '../capabilities/modules/status.js';
import type { ResourceStore } from '../resources.js';
import type { PluginLifecycleListener } from './lifecycle-events.js';

/** The owners of per-plugin state kept outside the plugin store. */
export interface PluginStateOwners {
  capabilities: Pick<CapabilityLayer, 'broker' | 'consents'>;
  notices: Pick<PluginNotices, 'forget'>;
  statusItems: Pick<StatusItems, 'clear'>;
  resources: Pick<ResourceStore, 'releasePlugin'>;
}

/**
 * Follows the plugin lifecycle outside the plugin store. A plugin turned off or removed loses its
 * capability calls in flight (`capability_gone`), its notices and its status item; a removed one
 * also loses its consents and waiting requests, so a later plugin with the same id starts with
 * none, and the resources it stored. Review acceptance changes nothing here: consents are asked
 * when an op needs one, never granted by a review.
 */
export function pluginStateCleanup(owners: PluginStateOwners): PluginLifecycleListener {
  const leave = (pluginId: string, message?: string) => {
    owners.capabilities.broker.endPlugin(pluginId, message);
    owners.notices.forget(pluginId);
    owners.statusItems.clear(pluginId);
  };
  return async (event) => {
    switch (event.type) {
      case 'disabled':
        leave(event.pluginId);
        return;
      case 'removed':
        leave(event.pluginId, 'The plugin was removed.');
        await owners.capabilities.consents.forget(event.pluginId);
        await owners.resources.releasePlugin(event.pluginId);
        return;
      case 'enabled':
      case 'reviewAccepted':
      case 'installed':
      case 'residentGrant':
        return;
    }
  };
}
