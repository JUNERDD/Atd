import { Type, type Static } from 'typebox';
import { McpOAuthClientSchema } from './components.js';
import { DetailPresentationSchema } from './detail-presentation.js';
import { ItemNameSchema } from './names.js';
import { JsonObjectSchema, LocalizedTextSchema, RelPathSchema } from './primitives.js';

/**
 * Plugin-level fields of the Atd extension (`plugin.json` `extensions["best.atd"]`), normalized.
 * They describe the plugin as a whole and are not items: they cannot be switched one by one.
 */

/** C1: `<module>.<op>`, for example `selection.read` or `agent.tasks.create`. */
export const CAPABILITY_OP_PATTERN = '^[a-z][a-z0-9]*(\\.[a-z][a-zA-Z0-9]*)+$';

/**
 * C2/C6: a lowercase host name with an optional leading `*.` (its subdomains), or a bare `*` for
 * any internet host, which is never implied and is flagged for review; no scheme, port or path.
 */
export const NET_HOST_PATTERN =
  '^(?:\\*|(?:\\*\\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)$';

/** C6: the `net.fetch` host that means any internet host. */
export const ANY_HOST = '*';

/** The only capability that takes `hosts` (D15). */
export const NET_FETCH_OP = 'net.fetch';

/** C2: one capability the plugin asks for, and why. The service checks `op` against its registry. */
export const CapabilityDeclarationSchema = Type.Object(
  {
    op: Type.String({ maxLength: 128, pattern: CAPABILITY_OP_PATTERN }),
    /** `net.fetch` only: the hosts it may reach, sorted and without duplicates. */
    hosts: Type.Optional(
      Type.Array(Type.String({ maxLength: 253, pattern: NET_HOST_PATTERN }), {
        minItems: 1,
        maxItems: 64,
      }),
    ),
    purpose: LocalizedTextSchema,
  },
  { additionalProperties: false },
);
export type CapabilityDeclaration = Static<typeof CapabilityDeclarationSchema>;

/** Where a hook applies (D17); absent means the host's default for the event. */
export const HookScopeSchema = Type.Union([
  Type.Literal('parent'),
  Type.Literal('subagent'),
  Type.Literal('codemode'),
]);
export type HookScope = Static<typeof HookScopeSchema>;

/** `policy` hooks may change the run and are awaited; `observe` hooks only watch (D8). */
export const HookModeSchema = Type.Union([Type.Literal('policy'), Type.Literal('observe')]);
export type HookMode = Static<typeof HookModeSchema>;

/** A hook event name (`tool.before`); the host owns which events and modes exist. */
export const HookEventSchema = Type.String({ maxLength: 128, pattern: CAPABILITY_OP_PATTERN });

/** C2: one hook subscription. Defaults are filled in: `priority` 0, `volatile` false. */
export const HookDeclarationSchema = Type.Object(
  {
    event: HookEventSchema,
    mode: HookModeSchema,
    /** Higher runs first; ties run in plugin id order. */
    priority: Type.Integer({ minimum: -100, maximum: 100 }),
    /** Sorted, without duplicates. */
    scopes: Type.Optional(Type.Array(HookScopeSchema, { minItems: 1, maxItems: 3 })),
    /** `prompt.compose`: recompute every run instead of once per session. */
    volatile: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type HookDeclaration = Static<typeof HookDeclarationSchema>;

/** C2: what the plugin may do through the host. Sorted by `op` and by `event`, then `mode`. */
export const AtdPermissionsSchema = Type.Object(
  {
    capabilities: Type.Array(CapabilityDeclarationSchema, { maxItems: 64 }),
    hooks: Type.Array(HookDeclarationSchema, { maxItems: 32 }),
  },
  { additionalProperties: false },
);
export type AtdPermissions = Static<typeof AtdPermissionsSchema>;

/** A plugin that declares nothing. */
export const EMPTY_PERMISSIONS: AtdPermissions = Object.freeze({
  capabilities: [],
  hooks: [],
});

/** When the host starts the runtime (design §4). */
export const RuntimeActivationSchema = Type.Union([
  Type.Literal('onRun'),
  Type.Literal('onCommand'),
  Type.Literal('onView'),
  Type.Literal('onSurface'),
  Type.Literal('onTrigger'),
]);
export type RuntimeActivation = Static<typeof RuntimeActivationSchema>;

/** The plugin's out-of-process code (L4). Installing never runs it. */
export const AtdRuntimeSchema = Type.Object(
  {
    /** The bundled entry module; a file inside the plugin. */
    entry: RelPathSchema,
    activation: Type.Array(RuntimeActivationSchema, { maxItems: 5 }),
    /** Keep running between uses (needs the user's consent in the host). */
    resident: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type AtdRuntime = Static<typeof AtdRuntimeSchema>;

/** Host-defined ids: a slot (`turnActions`) or an entry in one (`slash:builtin.translate`). */
export const LayoutIdSchema = Type.String({
  minLength: 1,
  maxLength: 256,
  pattern: '^[A-Za-z0-9][A-Za-z0-9:._-]*$',
});

/** Default arrangement of host slots the plugin proposes; the user's choice always wins (D10). */
export const AtdLayoutSchema = Type.Object(
  {
    hide: Type.Array(LayoutIdSchema, { maxItems: 256 }),
    /** Slot id to the entry ids the plugin puts first, in order. */
    order: Type.Record(LayoutIdSchema, Type.Array(LayoutIdSchema, { maxItems: 256 }), {
      maxProperties: 64,
    }),
  },
  { additionalProperties: false },
);
export type AtdLayout = Static<typeof AtdLayoutSchema>;

/** The plugin's settings page: a JSON Schema the host renders as a form. */
export const AtdSettingsSchema = Type.Object(
  { schema: JsonObjectSchema, source: RelPathSchema },
  { additionalProperties: false },
);
export type AtdSettings = Static<typeof AtdSettingsSchema>;

/** A BCP 47 language tag as locale files are named (`en`, `zh-CN`). */
export const LANGUAGE_TAG_PATTERN = '^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$';

/** Language to `%key%` table, from `<locales>/<lng>.json`. `en` is the fallback. */
export const AtdLocalesSchema = Type.Record(
  Type.String({ maxLength: 35, pattern: LANGUAGE_TAG_PATTERN }),
  Type.Record(Type.String({ maxLength: 128 }), Type.String({ maxLength: 4000 })),
  { maxProperties: 64 },
);
export type AtdLocales = Static<typeof AtdLocalesSchema>;

export const AtdDetailPresentationSchema = Type.Object(
  { sections: DetailPresentationSchema, locales: AtdLocalesSchema },
  { additionalProperties: false },
);
export type AtdDetailPresentation = Static<typeof AtdDetailPresentationSchema>;

/** Leading-dot lowercase DNS suffix (`.cloud.databricks.com`) for templated MCP HTTP URLs. */
export const HOST_SUFFIX_PATTERN =
  '^\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$';

/** Host allowlist policy for an HTTP MCP server whose URL interpolates `${settings.KEY}`. */
export const AtdMcpPolicySchema = Type.Object(
  {
    allowedHostSuffixes: Type.Optional(
      Type.Array(Type.String({ maxLength: 253, pattern: HOST_SUFFIX_PATTERN }), {
        maxItems: 64,
      }),
    ),
    allowCustomHttpsHost: Type.Optional(Type.Boolean()),
    allowLoopback: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type AtdMcpPolicy = Static<typeof AtdMcpPolicySchema>;

/** Bare executable name checked on `PATH` (no path separators or whitespace). */
export const PREREQUISITE_COMMAND_PATTERN = '^[A-Za-z0-9._-]+$';

/** External local CLI binary a plugin expects on the host (`uvx`, `docker`, `gcloud`). */
export const AtdPrerequisiteSchema = Type.Object(
  {
    kind: Type.Literal('binary'),
    command: Type.String({
      minLength: 1,
      maxLength: 64,
      pattern: PREREQUISITE_COMMAND_PATTERN,
    }),
    label: Type.Optional(LocalizedTextSchema),
    installUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    installCommand: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
    authHint: Type.Optional(LocalizedTextSchema),
  },
  { additionalProperties: false },
);
export type AtdPrerequisite = Static<typeof AtdPrerequisiteSchema>;

/** Everything plugin-level the Atd extension declared. Its items are ordinary components. */
export const AtdPluginSchema = Type.Object(
  {
    /** `engines.atd`: a semver range the host's API version must satisfy (C4). */
    engines: Type.Optional(
      Type.Object({ atd: Type.String({ maxLength: 256 }) }, { additionalProperties: false }),
    ),
    runtime: Type.Optional(AtdRuntimeSchema),
    permissions: AtdPermissionsSchema,
    settings: Type.Optional(AtdSettingsSchema),
    detail: Type.Optional(AtdDetailPresentationSchema),
    layout: Type.Optional(AtdLayoutSchema),
    mcpAuth: Type.Optional(
      Type.Record(ItemNameSchema, McpOAuthClientSchema, { maxProperties: 64 }),
    ),
    mcpPolicies: Type.Optional(
      Type.Record(ItemNameSchema, AtdMcpPolicySchema, { maxProperties: 64 }),
    ),
    prerequisites: Type.Optional(Type.Array(AtdPrerequisiteSchema, { maxItems: 64 })),
    locales: AtdLocalesSchema,
  },
  { additionalProperties: false },
);
export type AtdPlugin = Static<typeof AtdPluginSchema>;
