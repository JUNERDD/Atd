import { use } from 'react';
import { Blocks } from 'lucide-react';
import type { BlockOf } from '../../../client/agent/transcript-schema';
import { GenericBody } from './generic-body';
import { pluginToolDetails, pluginToolLabel } from './plugin-tool';
import { PluginToolRendererContext } from './plugin-tool-renderer';

/**
 * The expanded detail of a plugin tool's call: its plugin's drawing when the plugin has one and a
 * host draws it, else the generic card, headed by the tool's title (or name) with the plugin's
 * name as its trailing fact, then the call's arguments and result. A call that names no plugin
 * tool reads as any other call.
 */
export function PluginToolBody({ block }: { block: BlockOf<'tool'> }) {
  const render = use(PluginToolRendererContext);
  const label = pluginToolLabel(block);
  const details = pluginToolDetails(block);
  const renderer = details?.renderer;
  const generic = label ? (
    <GenericBody
      block={block}
      name={{ icon: Blocks, tool: label.tool, meta: label.plugin ?? undefined }}
    />
  ) : (
    <GenericBody block={block} />
  );
  const drawn =
    render && details && renderer
      ? render({ block, details: { ...details, renderer }, fallback: generic })
      : null;
  return drawn ?? generic;
}
