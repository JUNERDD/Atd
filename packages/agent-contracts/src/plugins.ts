import {
  AtdDetailPresentationSchema,
  FetchableSourceSpecSchema,
  InstalledPluginSchema,
  InstallPreviewSchema,
  ItemNameSchema,
  PluginCountsSchema,
  PluginDiagnosticSchema,
  PluginFormatSchema,
  PluginItemKindSchema as KitPluginItemKindSchema,
  PluginManifestSchema,
  PluginReviewStatusSchema,
  PluginSourceSpecSchema,
  ResolvedSourceSchema,
  Sha256Schema,
  SurfaceTypeSchema,
  UserConfigOptionSchema,
  type ItemBlocker,
} from '@atd/plugin-kit/model';
import { Type, type Static } from 'typebox';
import { PluginPresetSchema } from './plugin-presets.js';
import { PluginSettingsSchema } from './plugin-settings.js';

/**
 * Plugin management DTOs for `/v1/plugins`. The service owns the plugin model (plugin-kit resolves
 * host and installed plugins); clients only render it. Plugin ids are `builtin:core`, `user`
 * (Personal, which also holds the one memory item: its switch is the memory pause),
 * `shared:agents-skills`, or an installed plugin's manifest name, and are URL-encoded in paths.
 * Item kinds, counts, review state and install previews are plugin-kit's own schemas, so a kind
 * the kit adds reaches the wire without a copy to keep in step.
 *
 * Routes:
 * - `GET    /v1/plugins`                                     → PluginListResponse
 * - `GET    /v1/plugins/:id`                                 → PluginDetail
 * - `POST   /v1/plugins/:id/enabled`                         PluginEnabledRequest → PluginDetail
 * - `POST   /v1/plugins/:id/items/:kind/:name/enabled`       PluginEnabledRequest → PluginDetail
 * - `PUT    /v1/plugins/:id/config`                          PluginConfigRequest → PluginDetail
 * - `PUT    /v1/plugins/:id/settings`                        PluginSettingsRequest → PluginDetail
 * - `POST   /v1/plugins/:id/items/:kind/:name/duplicate`     → PluginDuplicateResponse
 * - `POST   /v1/plugins/:id/review/accept`                   PluginReviewAcceptRequest → PluginDetail
 * - `POST   /v1/plugins/preview`                             PluginPreviewRequest → PluginInstallPreview
 * - `POST   /v1/plugins/:id/update/preview`                  → PluginInstallPreview
 * - `POST   /v1/plugins/install`                             PluginInstallRequest → PluginDetail
 * - `DELETE /v1/plugins/:id`                                 → { removed: true }
 *
 * Turning on a plugin whose `engines.atd` range rejects this host is a 400; accepting a review
 * whose revision or permissions hash is no longer the installed one is a 409. Every mutation
 * emits the service `extensions` change event.
 */

export const PluginIdSchema = Type.String({ minLength: 1, maxLength: 128 });

/** Every item kind: the component kinds plugin-kit models, plus Personal's `memory`. */
export const PluginItemKindSchema = KitPluginItemKindSchema;
export type PluginItemKind = Static<typeof PluginItemKindSchema>;

/**
 * Why an item is not effective (plugin-kit `ItemBlocker`, in its precedence order). The service
 * assigns the kit's value to this field, so a blocker the kit adds fails its type check until it
 * is listed here.
 */
export const PluginItemBlockerSchema = Type.Enum([
  'engine',
  'plugin',
  'item',
  'review',
  'config',
  'collision',
] as const satisfies readonly ItemBlocker[]);
export type PluginItemBlocker = Static<typeof PluginItemBlockerSchema>;

/** `engines.atd` against `ATD_HOST_API_VERSION`; an incompatible plugin cannot be turned on. */
export const PluginEngineCheckSchema = Type.Object(
  { required: Type.String({ maxLength: 256 }), compatible: Type.Boolean() },
  { additionalProperties: false },
);

export const PluginSummarySchema = Type.Object(
  {
    id: PluginIdSchema,
    origin: Type.Union([Type.Literal('host'), Type.Literal('installed')]),
    name: Type.String({ maxLength: 256 }),
    displayName: Type.Optional(Type.String({ maxLength: 256 })),
    description: Type.String({ maxLength: 4000 }),
    version: Type.Optional(Type.String({ maxLength: 256 })),
    format: Type.Optional(PluginFormatSchema),
    /** Installed plugins: where it came from; `agent` when a task built and published it. */
    source: Type.Optional(PluginSourceSpecSchema),
    revision: Type.Optional(Type.String({ maxLength: 64 })),
    license: Type.Optional(Type.String({ maxLength: 256 })),
    installedAt: Type.Optional(Type.String()),
    enabled: Type.Boolean(),
    /** False when the plugin cannot be turned on at all (its `engine` is incompatible). */
    enableable: Type.Boolean(),
    toggleable: Type.Boolean(),
    removable: Type.Boolean(),
    updatable: Type.Boolean(),
    needsConfig: Type.Boolean(),
    counts: PluginCountsSchema,
    diagnostics: Type.Array(PluginDiagnosticSchema),
    /** Installed plugins that declare `engines.atd`. */
    engine: Type.Optional(PluginEngineCheckSchema),
    /**
     * Installed plugins: whether the current revision asks for more than the user last reviewed
     * (`needs-review`), with the difference and what may run until the review is accepted.
     */
    review: Type.Optional(PluginReviewStatusSchema),
    /** Installed plugins that declare a runtime: its entry module (the plugin page's runtime block). */
    runtime: Type.Optional(
      Type.Object({ entry: Type.String({ maxLength: 1024 }) }, { additionalProperties: false }),
    ),
    /** Installed plugins whose runtime asks to keep running: whether the user allowed it (C12). */
    resident: Type.Optional(
      Type.Object({ granted: Type.Boolean() }, { additionalProperties: false }),
    ),
    /**
     * A user app that became a plugin (T7): its current app version, for the "Agent · v4" label
     * and the app menu. Its `displayName` is the app's name.
     */
    app: Type.Optional(
      Type.Object({ version: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }),
    ),
  },
  { additionalProperties: false },
);
export type PluginSummary = Static<typeof PluginSummarySchema>;

export const PluginListResponseSchema = Type.Object(
  { plugins: Type.Array(PluginSummarySchema) },
  { additionalProperties: false },
);
export type PluginListResponse = Static<typeof PluginListResponseSchema>;

/** Redacted MCP transport/auth metadata on a `PluginItem` of kind `'mcp'` (values omitted). */
export const PluginMcpItemMetaSchema = Type.Object(
  {
    transport: Type.Union([Type.Literal('stdio'), Type.Literal('http')]),
    /** Redacted HTTP origin+pathname or stdio command+args; secrets, userinfo, query, env omitted. */
    endpoint: Type.Optional(Type.String({ maxLength: 2048 })),
    /** True when the bundle declares an explicit OAuth client (`best.atd.mcpAuth` or `.mcp.json` `oauth`). */
    oauth: Type.Boolean(),
    /** Declared HTTP header names (values omitted) so clients distinguish credential headers from open OAuth. */
    headerNames: Type.Array(Type.String({ maxLength: 256 })),
  },
  { additionalProperties: false },
);
export type PluginMcpItemMeta = Static<typeof PluginMcpItemMetaSchema>;

/** One item of a plugin as the settings UI lists it. */
export const PluginItemSchema = Type.Object(
  {
    pluginId: PluginIdSchema,
    kind: PluginItemKindSchema,
    /** Name inside the plugin. */
    localName: Type.String({ maxLength: 256 }),
    /** Qualified name the rest of the API uses (`<plugin>:<item>` for installed plugins). */
    name: Type.String({ maxLength: 256 }),
    /**
     * Display name when it differs from `name`: Personal commands are addressed by command id, so
     * their `name` is the id and `title` is the command's name; items of an installed plugin that
     * declare a title carry it in the user's language.
     */
    title: Type.Optional(Type.String({ maxLength: 256 })),
    description: Type.String({ maxLength: 4000 }),
    itemEnabled: Type.Boolean(),
    enabled: Type.Boolean(),
    blockedBy: Type.Optional(PluginItemBlockerSchema),
    /** Items of installed and shared plugins cannot be edited, only toggled or duplicated. */
    readOnly: Type.Boolean(),
    /** Redacted MCP transport/OAuth metadata; present only for installed `kind: 'mcp'` items. */
    mcp: Type.Optional(PluginMcpItemMetaSchema),
  },
  { additionalProperties: false },
);
export type PluginItem = Static<typeof PluginItemSchema>;

/** A configured value; sensitive values are never returned, only whether they are set. */
export const PluginConfigValueSchema = Type.Object(
  {
    set: Type.Boolean(),
    value: Type.Optional(Type.Union([Type.String(), Type.Number(), Type.Boolean()])),
  },
  { additionalProperties: false },
);

/**
 * Development mode of a plugin installed from a local folder (plan T3.9): whether it reinstalls
 * when the folder changes, and the last reinstall that failed. A failed reinstall keeps the
 * running revision (`keptRevision`) until a later one succeeds, which clears `failure`.
 */
export const PluginDevelopmentSchema = Type.Object(
  {
    sourcePath: Type.String({ minLength: 1, maxLength: 4096 }),
    follow: Type.Boolean(),
    state: Type.Union([
      Type.Literal('idle'),
      Type.Literal('watching'),
      Type.Literal('reinstalling'),
    ]),
    failure: Type.Optional(
      Type.Object(
        {
          message: Type.String({ maxLength: 4000 }),
          at: Type.String({ maxLength: 64 }),
          keptRevision: Type.String({ maxLength: 64 }),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type PluginDevelopment = Static<typeof PluginDevelopmentSchema>;

/** `PUT /v1/plugins/:id/development`: follow the source folder or stop following it. */
export const PluginDevelopmentRequestSchema = Type.Object(
  { follow: Type.Boolean() },
  { additionalProperties: false },
);

/** One of a plugin's surfaces as its settings page lists it (plugin-system plan T6). */
export const PluginSurfaceSummarySchema = Type.Object(
  {
    name: ItemNameSchema,
    type: SurfaceTypeSchema,
    /** In the service's language; absent when the manifest names none. */
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 4000 })),
    /** The `surface:<name>` item's switch. */
    enabled: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type PluginSurfaceSummary = Static<typeof PluginSurfaceSummarySchema>;

export const PluginDetailSchema = Type.Object(
  {
    plugin: PluginSummarySchema,
    manifest: Type.Optional(PluginManifestSchema),
    /** The installed revision's self-authored detail content and its locale entries. */
    presentation: Type.Optional(AtdDetailPresentationSchema),
    resolved: Type.Optional(ResolvedSourceSchema),
    items: Type.Array(PluginItemSchema),
    userConfig: Type.Array(UserConfigOptionSchema),
    config: Type.Record(Type.String(), PluginConfigValueSchema),
    /** Its model presets as this host maps them (plugin-presets.ts); absent when it has none. */
    presets: Type.Optional(Type.Array(PluginPresetSchema)),
    /** Development mode; present only for plugins installed from a local folder. */
    development: Type.Optional(PluginDevelopmentSchema),
    /** Its settings schema and stored values (plugin-settings.ts); absent when it declares none. */
    settings: Type.Optional(PluginSettingsSchema),
    /** Its surfaces in manifest order; absent when it has none. */
    surfaces: Type.Optional(Type.Array(PluginSurfaceSummarySchema)),
  },
  { additionalProperties: false },
);
export type PluginDetail = Static<typeof PluginDetailSchema>;

export const PluginEnabledRequestSchema = Type.Object(
  { enabled: Type.Boolean() },
  { additionalProperties: false },
);
export type PluginEnabledRequest = Static<typeof PluginEnabledRequestSchema>;

/** `null` clears a value. */
export const PluginConfigRequestSchema = Type.Object(
  {
    values: Type.Record(
      Type.String(),
      Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()]),
    ),
  },
  { additionalProperties: false },
);
export type PluginConfigRequest = Static<typeof PluginConfigRequestSchema>;

/**
 * `omitted` names the env and header entries an MCP copy left out because the plugin filled them
 * from a sensitive setting or an environment variable; they need re-entry. Empty for other kinds.
 */
export const PluginDuplicateResponseSchema = Type.Object(
  {
    kind: PluginItemKindSchema,
    name: Type.String({ maxLength: 256 }),
    omitted: Type.Array(Type.String({ maxLength: 256 })),
  },
  { additionalProperties: false },
);
export type PluginDuplicateResponse = Static<typeof PluginDuplicateResponseSchema>;

/**
 * Accepts the installed revision's whole scope as reviewed (D7): what the user saw, named by the
 * revision and permissions hash of the plugin's `review` status, so a review shown before an
 * update cannot accept what replaced it (409).
 */
export const PluginReviewAcceptRequestSchema = Type.Object(
  {
    revision: InstalledPluginSchema.properties.revision,
    permissionsHash: Sha256Schema,
  },
  { additionalProperties: false },
);
export type PluginReviewAcceptRequest = Static<typeof PluginReviewAcceptRequestSchema>;

/** Only sources the installer can fetch; agent-built plugins are published by their task. */
export const PluginPreviewRequestSchema = Type.Object(
  { source: FetchableSourceSpecSchema },
  { additionalProperties: false },
);
export type PluginPreviewRequest = Static<typeof PluginPreviewRequestSchema>;

export const PluginInstallRequestSchema = Type.Object(
  {
    previewId: Type.String({ minLength: 1, maxLength: 128 }),
    /**
     * When true, enables the plugin immediately after install if the preview passes the service's
     * zero-permission L1 catalog fast-path guard.
     */
    enable: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type PluginInstallRequest = Static<typeof PluginInstallRequestSchema>;

/**
 * A fetched bundle awaiting confirmation: plugin-kit's `InstallPreview`, with the review document
 * (programs, endpoints, runtime, capabilities, hooks, network hosts), the permissions hash and
 * its difference from the reviewed scope, and the engine check.
 */
export const PluginInstallPreviewSchema = InstallPreviewSchema;
export type PluginInstallPreview = Static<typeof PluginInstallPreviewSchema>;
