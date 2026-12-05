import { Type, type Static } from 'typebox';

/**
 * A plugin revision: the content hash the plugin store records for one installed copy (plugin-kit's
 * store pattern, mirrored here because plugin-kit stays independent of the contracts). Kept in a
 * module of its own that imports nothing else, so the transcript's tool details can name it
 * without pulling the plugin contracts into their import graph.
 */
export const PLUGIN_REVISION_PATTERN = '^[0-9a-f]{16,64}$';
export const PluginRevisionSchema = Type.String({ pattern: PLUGIN_REVISION_PATTERN });
export type PluginRevision = Static<typeof PluginRevisionSchema>;
