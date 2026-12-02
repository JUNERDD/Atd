import type { PluginToolDetails } from '@atd/agent-contracts';
import type { BlockOf } from '../../../client/agent/transcript-schema';

/**
 * The service names plugin tools `plugin__<plugin>__<tool>` by the MCP proxies' rules
 * (agent-service `plugins/tools/frozen.ts`): the plugin part never holds `__`, so the first `__`
 * after it ends it.
 */
const PLUGIN_PROXY = /^plugin__[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*__(.+)$/;

/** How a plugin tool's call reads: the tool's title or name, and its plugin's name when known. */
export interface PluginToolLabel {
  tool: string;
  plugin: string | null;
}

/**
 * A plugin tool call's details, which name its plugin and tool; null for any other call. A
 * runtime tool (`plugin__…`) and a plugin's MCP tool (`mcp__…`, `tool` `<server>/<tool>`) both
 * carry them, whatever the call's name.
 */
export function pluginToolDetails(block: BlockOf<'tool'>): PluginToolDetails | null {
  const data = block.details.data;
  return data?.type === 'plugin' ? data : null;
}

/**
 * The label of a plugin tool's call, or null for any other tool. A settled call's details name
 * the plugin and the tool's title; before they arrive (a running call, or a failed one from a
 * service that records none) a runtime tool's row reads the tool part of its model-visible name,
 * and the plugin as its permission names it. A plugin's MCP tool has details only once it
 * completes, and reads as an MCP call until then.
 */
export function pluginToolLabel(block: BlockOf<'tool'>): PluginToolLabel | null {
  const details = pluginToolDetails(block);
  if (details) return { tool: details.title || details.tool, plugin: details.pluginName };
  const tool = PLUGIN_PROXY.exec(block.name)?.[1];
  if (!tool) return null;
  const scope = block.permission?.scope;
  return { tool, plugin: scope?.tool === 'plugin' ? scope.pluginName : null };
}
