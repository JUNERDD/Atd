import { Type } from 'typebox';
import {
  AutomationActionSchema,
  RuleEffectSchema,
  SurfaceMaterialSchema,
  SurfaceTypeSchema,
  SurfaceWindowSchema,
} from '../model/atd-components.js';
import {
  CapabilityDeclarationSchema,
  HookEventSchema,
  HookModeSchema,
  HookScopeSchema,
  LayoutIdSchema,
  RuntimeActivationSchema,
} from '../model/atd.js';
import { PlacementIdSchema } from '../model/components.js';
import { FunctionNameSchema, ItemNameSchema } from '../model/names.js';
import {
  JsonObjectSchema,
  LocalizedTextSchema,
  RelPathSchema,
  SfSymbolSchema,
} from '../model/primitives.js';

/**
 * The `extensions["best.atd"]` input as authors write it (design §1). Every object is closed:
 * `readClosed` reports and drops undefined fields before validating. Paths are plugin-relative
 * and resolved through the plugin's `ReadonlyFs`, so they cannot leave the plugin root.
 */

const closed = { additionalProperties: false } as const;
const Name = ItemNameSchema;
const Text = LocalizedTextSchema;

export const RawEnginesSchema = Type.Object(
  { atd: Type.String({ minLength: 1, maxLength: 256 }) },
  closed,
);

export const RawRuntimeSchema = Type.Object(
  {
    entry: RelPathSchema,
    activation: Type.Optional(Type.Array(RuntimeActivationSchema, { maxItems: 5 })),
    resident: Type.Optional(Type.Boolean()),
  },
  closed,
);

export const RawCapabilitySchema = CapabilityDeclarationSchema;

export const RawHookSchema = Type.Object(
  {
    event: HookEventSchema,
    mode: HookModeSchema,
    priority: Type.Optional(Type.Integer({ minimum: -100, maximum: 100 })),
    scopes: Type.Optional(Type.Array(HookScopeSchema, { minItems: 1, maxItems: 3 })),
    volatile: Type.Optional(Type.Boolean()),
  },
  closed,
);

export const RawInstructionSchema = Type.Object(
  { name: Name, file: RelPathSchema, description: Type.Optional(Text) },
  closed,
);

export const RawAgentSchema = Type.Object(
  {
    name: Name,
    description: Type.String({ minLength: 1, maxLength: 4000 }),
    file: RelPathSchema,
    tools: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 256 }), { maxItems: 256 }),
    ),
    model: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  },
  closed,
);

export const RawRuleSchema = Type.Object(
  {
    name: Name,
    tool: Type.String({ minLength: 1, maxLength: 256 }),
    match: Type.Record(
      Type.String({ minLength: 1, maxLength: 128 }),
      Type.String({ maxLength: 1024 }),
      {
        maxProperties: 16,
      },
    ),
    effect: RuleEffectSchema,
    reason: Type.Optional(Text),
  },
  closed,
);

export const RawThemeSchema = Type.Object({ name: Name, title: Text, file: RelPathSchema }, closed);

export const RawToolSchema = Type.Object(
  {
    name: Name,
    title: Type.Optional(Text),
    description: Type.String({ minLength: 1, maxLength: 4000 }),
    /** A JSON Schema file inside the plugin, or the schema itself. */
    parameters: Type.Union([RelPathSchema, JsonObjectSchema]),
    renderer: Type.Optional(Name),
  },
  closed,
);

export const RawCommandHandlerSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal('prompt'),
      /** The prompt inline, in pi template syntax (`$1`, `$@`, `$ARGUMENTS`). */
      template: Type.Optional(Type.String({ minLength: 1, maxLength: 200000 })),
      /** Or a markdown file inside the plugin with the same syntax. */
      file: Type.Optional(RelPathSchema),
    },
    closed,
  ),
  Type.Object({ kind: Type.Literal('runtime'), fn: FunctionNameSchema }, closed),
  Type.Object({ kind: Type.Literal('view'), view: Name }, closed),
  Type.Object({ kind: Type.Literal('surface'), surface: Name }, closed),
]);

export const RawCommandSchema = Type.Object(
  {
    name: Name,
    title: Type.Optional(Text),
    description: Type.Optional(Type.String({ maxLength: 4000 })),
    argumentHint: Type.Optional(Type.String({ maxLength: 512 })),
    icon: Type.Optional(RelPathSchema),
    symbol: Type.Optional(SfSymbolSchema),
    handler: RawCommandHandlerSchema,
    placements: Type.Optional(Type.Array(PlacementIdSchema, { maxItems: 16 })),
    suggestedShortcut: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  },
  closed,
);

export const RawViewSchema = Type.Object(
  {
    name: Name,
    title: Text,
    description: Type.Optional(Text),
    icon: Type.Optional(RelPathSchema),
    /** Offer the view as a choice for the empty home screen. */
    home: Type.Optional(Type.Boolean()),
  },
  closed,
);

export const RawSurfaceSchema = Type.Object(
  {
    name: Name,
    kind: SurfaceTypeSchema,
    document: RelPathSchema,
    title: Type.Optional(Text),
    window: Type.Optional(SurfaceWindowSchema),
    material: Type.Optional(SurfaceMaterialSchema),
    /** `<mcp server>/<tool>` entries; validated by the loader, not the schema. */
    tools: Type.Optional(Type.Array(Type.String({ maxLength: 512 }), { maxItems: 64 })),
  },
  closed,
);

export const RawSettingsSchema = Type.Object({ schema: RelPathSchema }, closed);

export const RawLayoutSchema = Type.Object(
  {
    hide: Type.Optional(Type.Array(LayoutIdSchema, { maxItems: 256 })),
    order: Type.Optional(
      Type.Record(LayoutIdSchema, Type.Array(LayoutIdSchema, { maxItems: 256 }), {
        maxProperties: 64,
      }),
    ),
  },
  closed,
);

export const RawStatusItemSchema = Type.Object(
  {
    name: Name,
    title: Type.Optional(Text),
    symbol: Type.Optional(SfSymbolSchema),
    command: Type.Optional(Name),
  },
  closed,
);

export const RawAutomationSchema = Type.Object(
  {
    name: Name,
    title: Type.Optional(Text),
    /** The host's trigger shape; only `kind` is checked here. */
    trigger: Type.Object({ kind: Type.String({ minLength: 1, maxLength: 64 }) }),
    action: AutomationActionSchema,
  },
  closed,
);

export const RawPresetSchema = Type.Object(
  {
    name: Name,
    title: Type.Optional(Text),
    description: Type.Optional(Text),
    model: Type.Optional(
      Type.Object(
        {
          role: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
          id: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
        },
        closed,
      ),
    ),
    thinking: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
  },
  closed,
);

const triggerBase = { name: Name, title: Type.Optional(Text), fn: FunctionNameSchema };

export const RawTriggerSchema = Type.Union([
  Type.Object(
    {
      ...triggerBase,
      kind: Type.Literal('hotkey'),
      shortcut: Type.String({ minLength: 1, maxLength: 64 }),
    },
    closed,
  ),
  Type.Object(
    { ...triggerBase, kind: Type.Literal('schedule'), schedule: JsonObjectSchema },
    closed,
  ),
  Type.Object({ ...triggerBase, kind: Type.Literal('event'), event: HookEventSchema }, closed),
  Type.Object(
    {
      ...triggerBase,
      kind: Type.Literal('fileOpen'),
      types: Type.Array(Type.String({ minLength: 1, maxLength: 256 }), {
        minItems: 1,
        maxItems: 32,
      }),
    },
    closed,
  ),
]);

/** The sections whose shape is checked as a whole; the lists inside are read entry by entry. */
export const RawAtdSchema = Type.Object(
  {
    engines: Type.Optional(Type.Unknown()),
    runtime: Type.Optional(Type.Unknown()),
    permissions: Type.Optional(
      Type.Object(
        { capabilities: Type.Optional(Type.Unknown()), hooks: Type.Optional(Type.Unknown()) },
        closed,
      ),
    ),
    contributes: Type.Optional(
      Type.Object(
        {
          instructions: Type.Optional(Type.Unknown()),
          agents: Type.Optional(Type.Unknown()),
          rules: Type.Optional(Type.Unknown()),
          themes: Type.Optional(Type.Unknown()),
          tools: Type.Optional(Type.Unknown()),
          commands: Type.Optional(Type.Unknown()),
          views: Type.Optional(Type.Unknown()),
          surfaces: Type.Optional(Type.Unknown()),
          settings: Type.Optional(Type.Unknown()),
          detail: Type.Optional(Type.Unknown()),
          layout: Type.Optional(Type.Unknown()),
          statusItems: Type.Optional(Type.Unknown()),
          automations: Type.Optional(Type.Unknown()),
          presets: Type.Optional(Type.Unknown()),
          triggers: Type.Optional(Type.Unknown()),
        },
        closed,
      ),
    ),
    /** Pre-registered public or BYOA OAuth clients by MCP server name; read by `loadMcpAuth`. */
    mcpAuth: Type.Optional(Type.Unknown()),
    /** Host allowlist policies for templated HTTP MCP URLs; read by `loadMcpPolicies`. */
    mcpPolicies: Type.Optional(Type.Unknown()),
    /** External local CLI prerequisites checked on `PATH`; read by `loadPrerequisites`. */
    prerequisites: Type.Optional(Type.Unknown()),
    /** The directory of `<lng>.json` tables; read by `loadLocales`. */
    locales: Type.Optional(Type.Unknown()),
  },
  closed,
);
