import { Type, type Static } from 'typebox';
import { PluginIdSchema } from '@atd/agent-contracts';

/** The `plugin` tool's call schema and the description the model reads (C40 §1). */

const Dir = Type.String({
  minLength: 1,
  maxLength: 200,
  description:
    'scaffold, build: the plugin source folder, relative to the task folder. Default "plugin".',
});
const Summary = Type.String({ minLength: 1, maxLength: 500 });

/** The validated call: one variant per operation. */
export const PluginCallSchema = Type.Union([
  Type.Object(
    { op: Type.Literal('scaffold'), dir: Type.Optional(Dir), from: Type.Optional(PluginIdSchema) },
    { additionalProperties: false },
  ),
  Type.Object(
    { op: Type.Literal('build'), dir: Type.Optional(Dir), summary: Summary },
    { additionalProperties: false },
  ),
  Type.Object(
    { op: Type.Literal('diagnostics'), pluginId: PluginIdSchema },
    { additionalProperties: false },
  ),
  Type.Object({ op: Type.Literal('list') }, { additionalProperties: false }),
  Type.Object(
    {
      op: Type.Literal('slots'),
      slot: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      op: Type.Literal('capabilities'),
      module: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { op: Type.Literal('reload'), pluginId: PluginIdSchema },
    { additionalProperties: false },
  ),
]);
export type PluginCall = Static<typeof PluginCallSchema>;

/** What the model sees; providers need an object root, so the union above is flattened here. */
export const PluginToolParametersSchema = Type.Object(
  {
    op: Type.Union(
      [
        Type.Literal('scaffold'),
        Type.Literal('build'),
        Type.Literal('diagnostics'),
        Type.Literal('list'),
        Type.Literal('slots'),
        Type.Literal('capabilities'),
        Type.Literal('reload'),
      ],
      {
        description:
          "scaffold: start a plugin source in an empty folder, from the template or, with from, from the source of a plugin an agent built before, to change it. build: check, build and publish the source as the next revision of its plugin. diagnostics: the last build, runtime status and log, and the problems Settings shows for one plugin; useful whenever a plugin does not behave as expected. list: the installed plugins. slots: where the host lets plugins place commands, renderers and themes; useful before writing placements or layout. capabilities: what a plugin runtime or surface may call, with tiers and limits; useful before declaring permissions. reload: restart a plugin's runtime, for example after it crashed or stopped.",
      },
    ),
    dir: Type.Optional(Dir),
    from: Type.Optional(
      Type.String({
        description:
          'scaffold: the id of an agent-built plugin whose published source to restore into dir.',
      }),
    ),
    summary: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description: 'build: one line saying what this revision changes, shown in the approval.',
      }),
    ),
    pluginId: Type.Optional(
      Type.String({
        description: 'diagnostics, reload: the plugin id that build or list reported.',
      }),
    ),
    slot: Type.Optional(
      Type.String({ description: 'slots: one slot id to describe; omit for every slot.' }),
    ),
    module: Type.Optional(
      Type.String({
        description: 'capabilities: one module id, which adds its input and output schemas.',
      }),
    ),
  },
  { additionalProperties: false },
);

export const PLUGIN_TOOL_DESCRIPTION =
  'Create and maintain Atd plugins (plugin.json in the Agent Plugins format with the best.atd extension: skills, commands, hooks, rules, instructions, MCP servers, runtime code and surfaces) from source in this task folder. scaffold { dir?, from? } fills an empty folder (never overwrites). build { dir?, summary } validates, type-checks and builds runtime/index.ts and surfaces/<name>/index.html, then publishes the plugin after the user approves what it declares; the first build, or one asking for more than the user accepted, also reviews and turns the plugin on. A failed build publishes nothing and lists every error; type errors are reported without blocking. diagnostics { pluginId }, list, slots { slot? } and capabilities { module? } only read. reload { pluginId } restarts a plugin\'s runtime. User apps are not plugins here: the app tool builds them. dir defaults to "plugin".';
