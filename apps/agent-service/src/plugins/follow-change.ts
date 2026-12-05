import { CommandStore } from '../commands/store.js';

/**
 * What follows every stored plugin change beside the lifecycle the host announces: the MCP
 * authority and the automations reload their plugin layers, and the command list is announced.
 * The plugin routes run it after each write, and development mode after each reinstall.
 */
export async function followPluginChange(dataDir: string): Promise<void> {
  const { McpAuthority } = await import('../mcp/authority.js');
  await McpAuthority.refreshPlugins(dataDir);
  const { PluginAutomations } = await import('../automations/plugin-sync.js');
  await PluginAutomations.refresh(dataDir);
  CommandStore.announce(dataDir);
}
