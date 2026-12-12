import { Type, type Static } from 'typebox';
import { FunctionNameSchema, ItemNameSchema } from './names.js';
import {
  JsonObjectSchema,
  LocalizedTextSchema,
  RelPathSchema,
  SfSymbolSchema,
} from './primitives.js';

/**
 * The component kinds every format can produce: skills, agents, commands and MCP servers. The
 * kinds only the Atd extension contributes live in `atd-components.ts`.
 */

/** An Agent Skills folder: the host loads `entry` (a SKILL.md) with `dir` as its base. */
export const SkillComponentSchema = Type.Object(
  {
    kind: Type.Literal('skill'),
    name: ItemNameSchema,
    description: Type.String({ maxLength: 4000 }),
    dir: RelPathSchema,
    entry: RelPathSchema,
    /** Parsed SKILL.md frontmatter, verbatim; hosts pick the fields they support. */
    frontmatter: JsonObjectSchema,
  },
  { additionalProperties: false },
);

/** A subagent definition: markdown body is the system prompt. */
export const AgentComponentSchema = Type.Object(
  {
    kind: Type.Literal('agent'),
    name: ItemNameSchema,
    description: Type.String({ maxLength: 4000 }),
    /**
     * Tool names as written by the source; empty means "host default". A source value that is not
     * a list skips the agent instead, so an empty list never stands for an unreadable one.
     */
    tools: Type.Array(Type.String({ maxLength: 256 }), { maxItems: 256 }),
    /** Source model hint (`inherit`, an alias or an id); hosts map or ignore it. */
    model: Type.Optional(Type.String({ maxLength: 256 })),
    prompt: Type.String({ maxLength: 200000 }),
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

/** One piece of a command body: literal text or an argument reference (see command-template). */
export const CommandSegmentSchema = Type.Union([
  Type.Object({ type: Type.Literal('text'), text: Type.String() }, { additionalProperties: false }),
  /** All arguments as typed (`$ARGUMENTS`, `$@`). */
  Type.Object({ type: Type.Literal('arguments') }, { additionalProperties: false }),
  /** The Nth positional argument, 1-based regardless of the source format's indexing. */
  Type.Object(
    {
      type: Type.Literal('argument'),
      index: Type.Integer({ minimum: 1 }),
      fallback: Type.Optional(Type.String()),
    },
    { additionalProperties: false },
  ),
  /** A named argument declared in `arguments`. */
  Type.Object(
    { type: Type.Literal('named'), name: Type.String() },
    { additionalProperties: false },
  ),
]);
export type CommandSegment = Static<typeof CommandSegmentSchema>;

/**
 * What running a command does. `prompt` sends its `segments` to the agent (every format's
 * commands); the others exist only in the Atd extension: `runtime` calls an exported function of
 * the plugin runtime, `view` opens one of the plugin's views and `surface` one of its surfaces.
 */
export const CommandHandlerSchema = Type.Union([
  Type.Object({ kind: Type.Literal('prompt') }, { additionalProperties: false }),
  Type.Object(
    { kind: Type.Literal('runtime'), fn: FunctionNameSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal('view'), view: ItemNameSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal('surface'), surface: ItemNameSchema },
    { additionalProperties: false },
  ),
]);
export type CommandHandler = Static<typeof CommandHandlerSchema>;

/**
 * A host entry point a command asks to appear in (`slash`, `selectionToolbar`), optionally scoped
 * to one entity (`itemMenu:session`); host-validated.
 */
export const PlacementIdSchema = Type.String({
  minLength: 1,
  maxLength: 64,
  pattern: '^[a-z][A-Za-z0-9]*(:[a-z][A-Za-z0-9]*)?$',
});

/** A slash command / prompt template with its body parsed into segments. */
export const CommandComponentSchema = Type.Object(
  {
    kind: Type.Literal('command'),
    name: ItemNameSchema,
    description: Type.String({ maxLength: 4000 }),
    argumentHint: Type.Optional(Type.String({ maxLength: 512 })),
    arguments: Type.Array(
      Type.Object(
        {
          name: Type.String({ maxLength: 128 }),
          description: Type.Optional(Type.String({ maxLength: 1000 })),
        },
        { additionalProperties: false },
      ),
      { maxItems: 32 },
    ),
    /** The prompt body; empty unless `handler.kind` is `prompt`. */
    segments: Type.Array(CommandSegmentSchema),
    /** Tool names as written by the source; empty means "host default", as for agent `tools`. */
    allowedTools: Type.Array(Type.String({ maxLength: 256 }), { maxItems: 256 }),
    model: Type.Optional(Type.String({ maxLength: 256 })),
    handler: CommandHandlerSchema,
    /** Host entry points the plugin suggests, in its order; empty means the host's default. */
    placements: Type.Array(PlacementIdSchema, { maxItems: 16 }),
    /** Display title; the name is shown when absent. */
    title: Type.Optional(LocalizedTextSchema),
    /** An accelerator the plugin suggests; the user's own bindings and the host's always win. */
    suggestedShortcut: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    /** An SVG inside the plugin. */
    icon: Type.Optional(RelPathSchema),
    /** An SF Symbol for native placements, which cannot draw `icon`. */
    symbol: Type.Optional(SfSymbolSchema),
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

/**
 * A remote server's pre-registered OAuth client (`best.atd.mcpAuth` or Claude's `.mcp.json`
 * `oauth`). Never carries a literal client secret; `clientSecretSetting` names a `writeOnly`
 * plugin setting stored in the host SecretStore when a user-supplied OAuth app needs one.
 */
export const McpOAuthClientSchema = Type.Object(
  {
    clientId: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    clientSecretSetting: Type.Optional(ItemNameSchema),
    callbackPort: Type.Optional(Type.Integer({ minimum: 1, maximum: 65535 })),
    authServerMetadataUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
  },
  { additionalProperties: false },
);
export type McpOAuthClient = Static<typeof McpOAuthClientSchema>;

/** MCP transports the kit normalizes. Values still contain unsubstituted variables. */
export const McpTransportSchema = Type.Union([
  Type.Object(
    {
      type: Type.Literal('stdio'),
      command: Type.String({ minLength: 1, maxLength: 4096 }),
      args: Type.Array(Type.String({ maxLength: 8192 }), { maxItems: 256 }),
      env: Type.Record(Type.String(), Type.String({ maxLength: 8192 })),
      cwd: Type.Optional(Type.String({ maxLength: 4096 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('http'),
      /** `streamable-http` (default) or legacy `sse`. */
      protocol: Type.Union([Type.Literal('streamable-http'), Type.Literal('sse')]),
      url: Type.String({ minLength: 1, maxLength: 2048 }),
      headers: Type.Record(Type.String(), Type.String({ maxLength: 8192 })),
      /**
       * The OAuth client a sign-in uses, for servers without dynamic client registration (Claude's
       * `oauth`). A client secret is never part of a plugin: the user supplies it, if needed.
       */
      oauth: Type.Optional(McpOAuthClientSchema),
    },
    { additionalProperties: false },
  ),
]);
export type McpTransport = Static<typeof McpTransportSchema>;

export const McpComponentSchema = Type.Object(
  {
    kind: Type.Literal('mcp'),
    name: ItemNameSchema,
    transport: McpTransportSchema,
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

export type SkillComponent = Static<typeof SkillComponentSchema>;
export type AgentComponent = Static<typeof AgentComponentSchema>;
export type CommandComponent = Static<typeof CommandComponentSchema>;
export type McpComponent = Static<typeof McpComponentSchema>;
