import { Type, type Static } from 'typebox';
import { CAPABILITY_OP_PATTERN, HookEventSchema, HookModeSchema, HookScopeSchema } from './atd.js';
import { FunctionNameSchema, ItemNameSchema } from './names.js';
import { JsonObjectSchema, LocalizedTextSchema, RelPathSchema } from './primitives.js';

/**
 * Component kinds only the Atd extension (`extensions["best.atd"].contributes`) produces. Each is
 * an item: qualified `<plugin>:<item>` and switched on or off as `<kind>:<name>`. The kit models
 * and validates them; what each one does is the host's. `source` is the file it was read from.
 */

/** Standing text added to the agent's system prompt. */
export const InstructionComponentSchema = Type.Object(
  {
    kind: Type.Literal('instruction'),
    name: ItemNameSchema,
    description: Type.Optional(LocalizedTextSchema),
    /** Model-visible, read from `source` (at most 32768 characters). */
    text: Type.String({ minLength: 1, maxLength: 32768 }),
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

/** What a rule does when it matches; across plugins the strictest wins (block > ask > allow). */
export const RuleEffectSchema = Type.Union([
  Type.Literal('allow'),
  Type.Literal('ask'),
  Type.Literal('block'),
]);
export type RuleEffect = Static<typeof RuleEffectSchema>;

/** A declarative tool policy: input fields of `tool` matched by regular expressions. */
export const RuleComponentSchema = Type.Object(
  {
    kind: Type.Literal('rule'),
    name: ItemNameSchema,
    /** A host tool name (`shell`) or a qualified plugin tool name. */
    tool: Type.String({ minLength: 1, maxLength: 256 }),
    /** Input field to a JavaScript regular expression source; every entry must match. */
    match: Type.Record(
      Type.String({ minLength: 1, maxLength: 128 }),
      Type.String({ maxLength: 1024 }),
      {
        maxProperties: 16,
      },
    ),
    effect: RuleEffectSchema,
    reason: Type.Optional(LocalizedTextSchema),
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

/**
 * A selectable appearance. Many may be installed; the user's appearance setting picks the one
 * that applies, so themes are chosen rather than switched. The host validates `definition`.
 */
export const ThemeComponentSchema = Type.Object(
  {
    kind: Type.Literal('theme'),
    name: ItemNameSchema,
    title: LocalizedTextSchema,
    definition: JsonObjectSchema,
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

/** A model-callable tool the plugin runtime implements. */
export const ToolComponentSchema = Type.Object(
  {
    kind: Type.Literal('tool'),
    name: ItemNameSchema,
    title: Type.Optional(LocalizedTextSchema),
    /** Model-visible, never localized. */
    description: Type.String({ minLength: 1, maxLength: 4000 }),
    /** JSON Schema of the input; the host validates it before exposing the tool. */
    parameters: JsonObjectSchema,
    /** A `toolRenderer` surface of this plugin that draws the call. */
    renderer: Type.Optional(ItemNameSchema),
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

/**
 * One hook subscription from `permissions.hooks`, as an item so it can be switched off alone.
 * Named `<event with dashes>-<mode>` (`tool-before-policy`); the runtime handles it.
 */
export const HookComponentSchema = Type.Object(
  {
    kind: Type.Literal('hook'),
    name: ItemNameSchema,
    event: HookEventSchema,
    mode: HookModeSchema,
    priority: Type.Integer({ minimum: -100, maximum: 100 }),
    scopes: Type.Optional(Type.Array(HookScopeSchema, { minItems: 1, maxItems: 3 })),
    volatile: Type.Boolean(),
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

/** A host-drawn view the runtime fills with data (design §5). */
export const ViewComponentSchema = Type.Object(
  {
    kind: Type.Literal('view'),
    name: ItemNameSchema,
    title: LocalizedTextSchema,
    description: Type.Optional(LocalizedTextSchema),
    icon: Type.Optional(RelPathSchema),
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

/** Where an embedded surface document is shown. */
export const SurfaceTypeSchema = Type.Union([
  Type.Literal('toolRenderer'),
  Type.Literal('settings'),
  Type.Literal('overlay'),
  Type.Literal('window'),
  Type.Literal('panel'),
]);
export type SurfaceType = Static<typeof SurfaceTypeSchema>;

/** A plugin-authored HTML document the host embeds in a sandbox (design §6). */
export const SurfaceComponentSchema = Type.Object(
  {
    kind: Type.Literal('surface'),
    name: ItemNameSchema,
    type: SurfaceTypeSchema,
    /** The HTML entry inside the plugin. */
    document: RelPathSchema,
    title: Type.Optional(LocalizedTextSchema),
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

/** What an automation does when its trigger fires. */
export const AutomationActionSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal('command'),
      /** A command of this plugin. */
      command: ItemNameSchema,
      input: Type.Optional(Type.String({ maxLength: 32768 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal('prompt'), prompt: Type.String({ minLength: 1, maxLength: 32768 }) },
    { additionalProperties: false },
  ),
]);
export type AutomationAction = Static<typeof AutomationActionSchema>;

/** A scheduled or event-driven agent task the plugin proposes; the user turns it on. */
export const AutomationComponentSchema = Type.Object(
  {
    kind: Type.Literal('automation'),
    name: ItemNameSchema,
    title: Type.Optional(LocalizedTextSchema),
    /** The host's automation trigger, verbatim; it has a string `kind` and the host checks it. */
    trigger: JsonObjectSchema,
    action: AutomationActionSchema,
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

/** A named model and thinking choice the user can pick. */
export const PresetComponentSchema = Type.Object(
  {
    kind: Type.Literal('preset'),
    name: ItemNameSchema,
    title: Type.Optional(LocalizedTextSchema),
    description: Type.Optional(LocalizedTextSchema),
    /** A host model role (`fast`) or a model id; the host maps or ignores either. */
    model: Type.Optional(
      Type.Object(
        {
          role: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
          id: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
        },
        { additionalProperties: false },
      ),
    ),
    thinking: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

/** What starts a trigger's runtime function. */
export const TriggerSourceSchema = Type.Union([
  Type.Object(
    { kind: Type.Literal('hotkey'), shortcut: Type.String({ minLength: 1, maxLength: 64 }) },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal('schedule'), schedule: JsonObjectSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal('event'),
      event: Type.String({ maxLength: 128, pattern: CAPABILITY_OP_PATTERN }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal('fileOpen'),
      /** Uniform type identifiers (`public.pdf`). */
      types: Type.Array(Type.String({ minLength: 1, maxLength: 256 }), {
        minItems: 1,
        maxItems: 32,
      }),
    },
    { additionalProperties: false },
  ),
]);
export type TriggerSource = Static<typeof TriggerSourceSchema>;

/** Runs an exported runtime function without the agent. */
export const TriggerComponentSchema = Type.Object(
  {
    kind: Type.Literal('trigger'),
    name: ItemNameSchema,
    title: Type.Optional(LocalizedTextSchema),
    on: TriggerSourceSchema,
    fn: FunctionNameSchema,
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

/** A menu bar item; the runtime updates it through `status.set`. */
export const StatusItemComponentSchema = Type.Object(
  {
    kind: Type.Literal('statusItem'),
    name: ItemNameSchema,
    title: Type.Optional(LocalizedTextSchema),
    /** An SF Symbol name. */
    symbol: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    /** A command of this plugin to run on a click. */
    command: Type.Optional(ItemNameSchema),
    source: RelPathSchema,
  },
  { additionalProperties: false },
);

export type InstructionComponent = Static<typeof InstructionComponentSchema>;
export type RuleComponent = Static<typeof RuleComponentSchema>;
export type ThemeComponent = Static<typeof ThemeComponentSchema>;
export type ToolComponent = Static<typeof ToolComponentSchema>;
export type HookComponent = Static<typeof HookComponentSchema>;
export type ViewComponent = Static<typeof ViewComponentSchema>;
export type SurfaceComponent = Static<typeof SurfaceComponentSchema>;
export type AutomationComponent = Static<typeof AutomationComponentSchema>;
export type PresetComponent = Static<typeof PresetComponentSchema>;
export type TriggerComponent = Static<typeof TriggerComponentSchema>;
export type StatusItemComponent = Static<typeof StatusItemComponentSchema>;
