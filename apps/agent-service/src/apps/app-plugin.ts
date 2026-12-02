import { isAgentReservedName, type InstalledPlugin } from '@atd/plugin-kit';

/**
 * Whether an installed plugin is a user app (C38 §1): published by an `agent` source under an app
 * id, a name only that source may take. Its window opens through the app path, never as a plugin
 * surface (C38 §2), so the surface routes refuse it and its plugin page shows no surface switch.
 * Decided from the record alone, so it holds from the first publish, before the app's overlay is
 * written.
 */
export function isAppPlugin(plugin: Pick<InstalledPlugin, 'id' | 'source'>): boolean {
  return plugin.source.kind === 'agent' && isAgentReservedName(plugin.id);
}
