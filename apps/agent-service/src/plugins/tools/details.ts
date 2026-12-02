import { Compile } from 'typebox/compile';
import { PluginToolDetailsSchema, type PluginToolDetails } from '@atd/agent-contracts';

/**
 * A plugin tool's block details (transcript-details/index.ts): what its proxy wrote on the result
 * (proxy.ts `pluginToolDetails`), passed on only when it is exactly that shape.
 */

/** Every plugin tool's model-visible name starts so (frozen.ts); no other tool's does. */
const PLUGIN_TOOL_PREFIX = 'plugin__';

const Details = Compile(PluginToolDetailsSchema);

export function isPluginToolName(name: string): boolean {
  return name.startsWith(PLUGIN_TOOL_PREFIX);
}

export function projectPluginToolDetails(raw: unknown): PluginToolDetails | undefined {
  return Details.Check(raw) ? raw : undefined;
}
