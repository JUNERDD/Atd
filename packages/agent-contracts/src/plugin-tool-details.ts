import { Type, type Static } from 'typebox';
import { PluginRevisionSchema } from './plugin-revisions.js';

/**
 * A plugin's tool call as the transcript shows it (plugin-system design §5, decision C36): a
 * runtime tool (`plugin__<plugin>__<tool>`), or a call to one of the plugin's own MCP tools that a
 * `toolRenderer` surface names under `tools` (`tool` is then `<server>/<tool>`). It says which
 * plugin answered, the tool's name within it and its title in the run's language, and the
 * `toolRenderer` surface that may draw the call in the revision that answered it. Names are user
 * data, never translated.
 */
export const PluginToolDetailsSchema = Type.Object(
  {
    type: Type.Literal('plugin'),
    pluginId: Type.String({ minLength: 1, maxLength: 128 }),
    pluginName: Type.String({ minLength: 1, maxLength: 256 }),
    /** A runtime tool's item name, or `<mcp server>/<tool>` for a rendered MCP tool. */
    tool: Type.String({ minLength: 1, maxLength: 257 }),
    title: Type.Optional(Type.String({ maxLength: 256 })),
    renderer: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    /**
     * The plugin revision that answered, so the renderer frames that revision's document; a
     * renderer whose revision is gone falls back to the generic card. Absent on older calls.
     */
    revision: Type.Optional(PluginRevisionSchema),
  },
  { additionalProperties: false },
);
export type PluginToolDetails = Static<typeof PluginToolDetailsSchema>;
