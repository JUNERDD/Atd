import { Type, type Static } from 'typebox';
import { AtdPluginSchema } from './atd.js';
import { PluginDiagnosticSchema } from './diagnostics.js';
import { PluginComponentSchema } from './kinds.js';
import { PluginNameSchema } from './names.js';

// The normalized components belong to this model; they live in their own modules for size.
export * from './components.js';
export * from './atd-components.js';
export * from './kinds.js';

/** The bundle layout an adapter recognized. `skill` is a bare Agent Skills folder. */
export const PluginFormatSchema = Type.Union([
  Type.Literal('agent-plugins'),
  Type.Literal('claude'),
  Type.Literal('pi'),
  Type.Literal('skill'),
]);
export type PluginFormat = Static<typeof PluginFormatSchema>;

/**
 * Where an installed plugin is fetched from. Specs are exactly what the user typed, parsed:
 * a git `ref` is resolved to a commit at fetch time and `subdir` selects a plugin inside a repo.
 */
export const FetchableSourceSpecSchema = Type.Union([
  Type.Object(
    { kind: Type.Literal('local'), path: Type.String({ minLength: 1, maxLength: 4096 }) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal('npm'),
      /** Package name with an optional version or range: `name`, `name@1.2.3`, `@scope/name@^2`. */
      spec: Type.String({ minLength: 1, maxLength: 512 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal('git'),
      url: Type.String({ minLength: 1, maxLength: 2048 }),
      ref: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
      subdir: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal('catalog'),
      id: PluginNameSchema,
    },
    { additionalProperties: false },
  ),
]);
export type FetchableSourceSpec = Static<typeof FetchableSourceSpecSchema>;

/** Task ids as the host writes them; the kit only records the id. */
export const SourceTaskIdSchema = Type.String({ pattern: '^[A-Za-z0-9_-]{1,128}$' });

/**
 * A plugin's source: one the installer fetches, or `agent` for a bundle an agent task built and
 * published (`PluginInstaller.publish`). An agent source has nothing to fetch or update from; it
 * records the task that published the current revision.
 */
export const PluginSourceSpecSchema = Type.Union([
  ...FetchableSourceSpecSchema.anyOf,
  Type.Object(
    { kind: Type.Literal('agent'), taskId: SourceTaskIdSchema },
    { additionalProperties: false },
  ),
]);
export type PluginSourceSpec = Static<typeof PluginSourceSpecSchema>;

/** What a fetch pinned: the commit, the exact npm version and tarball integrity, or nothing. */
export const ResolvedSourceSchema = Type.Object(
  {
    commit: Type.Optional(Type.String({ pattern: '^[0-9a-f]{40}$' })),
    version: Type.Optional(Type.String({ maxLength: 256 })),
    integrity: Type.Optional(Type.String({ maxLength: 512 })),
  },
  { additionalProperties: false },
);
export type ResolvedSource = Static<typeof ResolvedSourceSchema>;

export const PluginAuthorSchema = Type.Object(
  {
    name: Type.Optional(Type.String({ maxLength: 256 })),
    email: Type.Optional(Type.String({ maxLength: 256 })),
    url: Type.Optional(Type.String({ maxLength: 2048 })),
  },
  { additionalProperties: false },
);

/** Format-neutral manifest metadata. Unknown source fields never reach it (see diagnostics). */
export const PluginManifestSchema = Type.Object(
  {
    name: PluginNameSchema,
    displayName: Type.Optional(Type.String({ maxLength: 256 })),
    version: Type.Optional(Type.String({ maxLength: 256 })),
    description: Type.Optional(Type.String({ maxLength: 4000 })),
    license: Type.Optional(Type.String({ maxLength: 256 })),
    homepage: Type.Optional(Type.String({ maxLength: 2048 })),
    repository: Type.Optional(Type.String({ maxLength: 2048 })),
    author: Type.Optional(PluginAuthorSchema),
    keywords: Type.Optional(Type.Array(Type.String({ maxLength: 128 }), { maxItems: 64 })),
  },
  { additionalProperties: false },
);
export type PluginManifest = Static<typeof PluginManifestSchema>;

/** A value the user supplies at configure time (Claude `userConfig`). */
export const UserConfigOptionSchema = Type.Object(
  {
    key: Type.String({ pattern: '^[A-Za-z_][A-Za-z0-9_]*$', maxLength: 128 }),
    type: Type.Union([
      Type.Literal('string'),
      Type.Literal('number'),
      Type.Literal('boolean'),
      Type.Literal('directory'),
      Type.Literal('file'),
    ]),
    title: Type.Optional(Type.String({ maxLength: 256 })),
    description: Type.Optional(Type.String({ maxLength: 2000 })),
    required: Type.Boolean(),
    /** Sensitive values live only in the host SecretStore and are redacted from bodies. */
    sensitive: Type.Boolean(),
    default: Type.Optional(Type.Union([Type.String(), Type.Number(), Type.Boolean()])),
    options: Type.Optional(Type.Array(Type.String({ maxLength: 256 }), { maxItems: 100 })),
    min: Type.Optional(Type.Number()),
    max: Type.Optional(Type.Number()),
  },
  { additionalProperties: false },
);
export type UserConfigOption = Static<typeof UserConfigOptionSchema>;
export type UserConfigValue = string | number | boolean;

/** Components one plugin may contribute; adapters skip the rest with a diagnostic. */
export const MAX_COMPONENTS = 1000;

/** An adapter's output: everything the kit imports from one bundle, before substitution. */
export const NormalizedPluginSchema = Type.Object(
  {
    format: PluginFormatSchema,
    manifest: PluginManifestSchema,
    components: Type.Array(PluginComponentSchema, { maxItems: MAX_COMPONENTS }),
    userConfig: Type.Array(UserConfigOptionSchema),
    diagnostics: Type.Array(PluginDiagnosticSchema),
    /** Plugin-level fields of the Atd extension, when the bundle declares one. */
    atd: Type.Optional(AtdPluginSchema),
  },
  { additionalProperties: false },
);
export type NormalizedPlugin = Static<typeof NormalizedPluginSchema>;
