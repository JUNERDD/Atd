import { Type, type Static } from 'typebox';

/**
 * Curated marketplace catalog and local prerequisite check DTOs:
 * - `GET  /v1/plugins/catalog`              → MarketplaceCatalogResponse
 * - `POST /v1/plugins/prerequisites/check`  PluginPrerequisitesCheckRequest → PluginPrerequisitesCheckResponse
 */

export const MARKETPLACE_CATEGORIES = [
  'business',
  'developer',
  'data',
  'productivity',
  'design',
  'science',
  'safety',
  'appearance',
] as const;

export const MarketplaceCategorySchema = Type.Enum(MARKETPLACE_CATEGORIES);
export type MarketplaceCategory = Static<typeof MarketplaceCategorySchema>;

/** A marketplace card in assistant Markdown accepts only a catalog slug, never a URL. */
export const PLUGIN_CARD_TAG = 'plugin-card';
export const PLUGIN_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const PluginSetupKindSchema = Type.Union([
  Type.Literal('instant'),
  Type.Literal('oauth'),
  Type.Literal('form'),
  Type.Literal('local'),
]);
export type PluginSetupKind = Static<typeof PluginSetupKindSchema>;

export const MarketplaceLocalizedSchema = Type.Object(
  {
    en: Type.String({ minLength: 1 }),
    zh: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);
export type MarketplaceLocalized = Static<typeof MarketplaceLocalizedSchema>;

const PREREQUISITE_COMMAND_PATTERN = '^[A-Za-z0-9._-]+$';

export const PluginPrerequisiteSchema = Type.Object(
  {
    kind: Type.Literal('binary'),
    command: Type.String({ pattern: PREREQUISITE_COMMAND_PATTERN, maxLength: 64 }),
    label: Type.Optional(MarketplaceLocalizedSchema),
    installUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    installCommand: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
    authHint: Type.Optional(MarketplaceLocalizedSchema),
  },
  { additionalProperties: false },
);
export type PluginPrerequisite = Static<typeof PluginPrerequisiteSchema>;

export const PluginPrerequisitesCheckRequestSchema = Type.Object(
  {
    commands: Type.Array(Type.String({ pattern: PREREQUISITE_COMMAND_PATTERN, maxLength: 64 }), {
      minItems: 1,
      maxItems: 16,
    }),
  },
  { additionalProperties: false },
);
export type PluginPrerequisitesCheckRequest = Static<typeof PluginPrerequisitesCheckRequestSchema>;

export const PluginPrerequisiteStatusSchema = Type.Object(
  {
    command: Type.String({ minLength: 1, maxLength: 64 }),
    ready: Type.Boolean(),
    via: Type.Optional(Type.Union([Type.Literal('path'), Type.Literal('bundled')])),
    resolvedPath: Type.Optional(Type.Union([Type.String({ maxLength: 2048 }), Type.Null()])),
  },
  { additionalProperties: false },
);
export type PluginPrerequisiteStatus = Static<typeof PluginPrerequisiteStatusSchema>;

export const PluginPrerequisitesCheckResponseSchema = Type.Object(
  {
    results: Type.Array(PluginPrerequisiteStatusSchema),
  },
  { additionalProperties: false },
);
export type PluginPrerequisitesCheckResponse = Static<
  typeof PluginPrerequisitesCheckResponseSchema
>;

export const MarketplaceConnectionStateSchema = Type.Union([
  Type.Literal('none'),
  Type.Literal('ready'),
  Type.Literal('auth_required'),
  Type.Literal('needs_approval'),
  Type.Literal('needs_config'),
  Type.Literal('connecting'),
  Type.Literal('disconnected'),
  Type.Literal('error'),
]);
export type MarketplaceConnectionState = Static<typeof MarketplaceConnectionStateSchema>;

export const MarketplaceCatalogEntrySchema = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 128 }),
    version: Type.String({ minLength: 1, maxLength: 64 }),
    updated: Type.String({ minLength: 1, maxLength: 64 }),
    tarball: Type.String({ minLength: 1, maxLength: 1024 }),
    integrity: Type.String({ minLength: 1, maxLength: 256 }),
    bytes: Type.Integer({ minimum: 0 }),
    engines: Type.Object(
      { atd: Type.String({ minLength: 1, maxLength: 256 }) },
      { additionalProperties: false },
    ),
    layer: Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3), Type.Literal(4)]),
    category: MarketplaceCategorySchema,
    title: MarketplaceLocalizedSchema,
    tagline: MarketplaceLocalizedSchema,
    summary: MarketplaceLocalizedSchema,
    icon: Type.Union([Type.String({ maxLength: 256 }), Type.Null()]),
    setupKind: PluginSetupKindSchema,
    featured: Type.Boolean(),
    authOptional: Type.Optional(Type.Boolean()),
    prerequisites: Type.Optional(Type.Array(PluginPrerequisiteSchema)),
    installed: Type.Boolean(),
    enabled: Type.Boolean(),
    needsConfig: Type.Boolean(),
    mcpServerIds: Type.Array(Type.String({ maxLength: 256 })),
    connectionState: MarketplaceConnectionStateSchema,
  },
  { additionalProperties: false },
);
export type MarketplaceCatalogEntry = Static<typeof MarketplaceCatalogEntrySchema>;

export const MarketplaceCatalogResponseSchema = Type.Object(
  {
    version: Type.Literal(1),
    generatedAt: Type.String({ maxLength: 64 }),
    stale: Type.Boolean(),
    offline: Type.Optional(Type.Boolean()),
    plugins: Type.Array(MarketplaceCatalogEntrySchema),
  },
  { additionalProperties: false },
);
export type MarketplaceCatalogResponse = Static<typeof MarketplaceCatalogResponseSchema>;
