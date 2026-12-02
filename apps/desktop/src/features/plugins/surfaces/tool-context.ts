import {
  jsonByteLength,
  PLUGIN_SURFACE_TOOL_CONTEXT_MAX_BYTES,
  type PluginSurfaceToolContext,
} from '@atd/agent-contracts';
import type { BlockOf } from '../../../client/agent/transcript-schema';

/** Room the trimmed result text leaves for escapes and multi-byte characters it may hold. */
const TRIM_MARGIN = 64;

/** The context with its result text cut so the whole stays within the limit. */
function trimContent(context: PluginSurfaceToolContext): PluginSurfaceToolContext {
  const over = jsonByteLength(context) - PLUGIN_SURFACE_TOOL_CONTEXT_MAX_BYTES;
  const content = context.content.map((piece) =>
    piece.type === 'text'
      ? { ...piece, text: piece.text.slice(0, Math.max(0, piece.text.length - over - TRIM_MARGIN)) }
      : piece,
  );
  return { ...context, content };
}

/** Each step gives up more of the call: its result's tail, then its input, then its result. */
const SHRINK: readonly ((context: PluginSurfaceToolContext) => PluginSurfaceToolContext)[] = [
  trimContent,
  (context) => ({ ...context, input: null }),
  (context) => ({ ...context, content: [] }),
];

/**
 * A tool renderer's call as its surface receives it (`PluginSurfaceToolContext`): the call's id,
 * the plugin's name for the tool (`PluginToolDetails.tool`), what it was given, and its result so
 * far as text (the transcript keeps no images of a call). A call past
 * `PLUGIN_SURFACE_TOOL_CONTEXT_MAX_BYTES` gives up its result's tail first, then its input, then
 * its result.
 */
export function toolContext(block: BlockOf<'tool'>, tool: string): PluginSurfaceToolContext {
  const text = block.status === 'running' ? block.partial : block.output;
  let context: PluginSurfaceToolContext = {
    toolCallId: block.callId,
    tool,
    input: block.args,
    status: block.status,
    isError: block.status === 'failed' || block.status === 'declined',
    content: text ? [{ type: 'text', text }] : [],
  };
  for (const shrink of SHRINK) {
    if (jsonByteLength(context) <= PLUGIN_SURFACE_TOOL_CONTEXT_MAX_BYTES) return context;
    context = shrink(context);
  }
  return context;
}
