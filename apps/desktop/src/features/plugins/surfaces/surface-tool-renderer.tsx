import type { PluginToolRenderer } from '../../agent/transcript/plugin-tool-renderer';
import { PluginSurfaceToolCard } from './surface-tool-card';

/**
 * The transcript's drawing of plugin tool calls (`PluginToolRendererContext`): every call whose
 * details name a renderer goes to its `toolRenderer` surface's card, which falls back to the
 * generic card itself when the surface cannot draw it.
 */
export const renderPluginSurfaceTool: PluginToolRenderer = (props) => (
  <PluginSurfaceToolCard {...props} />
);
