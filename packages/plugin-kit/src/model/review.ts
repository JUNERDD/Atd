import { Type, type Static } from 'typebox';
import {
  AtdPermissionsSchema,
  CapabilityDeclarationSchema,
  EMPTY_PERMISSIONS,
  HookDeclarationSchema,
  RuntimeActivationSchema,
} from './atd.js';
import { ComponentKindSchema, LEGACY_KINDS } from './kinds.js';
import { RelPathSchema, Sha256Schema } from './primitives.js';

/**
 * Review model (D7). A plugin's reviewable scope is its permissions, its executable entry points
 * and the kinds it contributes. The user reviews a scope when confirming an install or accepting a
 * review; while a later revision asks for more than the reviewed scope covers, only the reviewed
 * part runs.
 */

/** An executable entry point: `runtime:<entry>`, `hook:<event>/<mode>`, `tool:<name>`, … */
export const ExecutableSchema = Type.String({ minLength: 1, maxLength: 512 });

/**
 * What the installer computed from a revision's files (it needs hashing, which the pure entry
 * points cannot do). Stored with the installed plugin and recomputed by `renormalize`.
 */
export const PluginFingerprintSchema = Type.Object(
  {
    /** C3: SHA-256 over the canonical JSON of `{ permissions, executables }`. */
    permissionsHash: Sha256Schema,
    /** Sorted. */
    executables: Type.Array(ExecutableSchema, { maxItems: 2048 }),
    /**
     * Plugins with a runtime: the content hash of the entry's directory. It binds only the
     * trusted tier (D6): a change stops a trusted runtime and asks for re-trust. Review, consents
     * and the resident grant never depend on it (C3 v2).
     */
    runtimeContentHash: Type.Optional(Type.String({ pattern: '^[0-9a-f]{32,64}$' })),
    /** `<kind>:<name>` to content hash, for the kinds a run freezes by content. */
    content: Type.Record(Type.String({ maxLength: 160 }), Sha256Schema),
  },
  { additionalProperties: false },
);
export type PluginFingerprint = Static<typeof PluginFingerprintSchema>;

/** The scope the user last reviewed for one plugin, kept in `state.json` across updates. */
export const ReviewedScopeSchema = Type.Object(
  {
    revision: Type.String({ pattern: '^[0-9a-f]{16,64}$' }),
    permissionsHash: Sha256Schema,
    permissions: AtdPermissionsSchema,
    executables: Type.Array(ExecutableSchema, { maxItems: 2048 }),
    kinds: Type.Array(ComponentKindSchema, { maxItems: 32 }),
    reviewedAt: Type.String({ maxLength: 64 }),
  },
  { additionalProperties: false },
);
export type ReviewedScope = Static<typeof ReviewedScopeSchema>;

/** The part of a scope a review covers; what `ReviewedScope` and a revision are compared on. */
export interface ReviewScope {
  permissions: ReviewedScope['permissions'];
  executables: readonly string[];
  kinds: ReviewedScope['kinds'];
}

/**
 * The scope of a plugin without a recorded review: plugins installed before reviews existed, and
 * agent publishes the user has not reviewed yet. It is what installing has always allowed: the
 * legacy kinds, no permissions and no executables.
 */
export const BASELINE_REVIEWED_SCOPE: ReviewScope = Object.freeze({
  permissions: EMPTY_PERMISSIONS,
  executables: [],
  kinds: [...LEGACY_KINDS],
});

/** Added and removed entries between two scopes, for previews and the re-review dialog. */
export const PermissionDiffSchema = Type.Object(
  {
    capabilities: Type.Object(
      {
        added: Type.Array(CapabilityDeclarationSchema),
        removed: Type.Array(CapabilityDeclarationSchema),
      },
      { additionalProperties: false },
    ),
    /** `net.fetch` hosts. */
    hosts: Type.Object(
      { added: Type.Array(Type.String()), removed: Type.Array(Type.String()) },
      { additionalProperties: false },
    ),
    /** A hook whose declaration changed appears once in each list. */
    hooks: Type.Object(
      { added: Type.Array(HookDeclarationSchema), removed: Type.Array(HookDeclarationSchema) },
      { additionalProperties: false },
    ),
    executables: Type.Object(
      { added: Type.Array(ExecutableSchema), removed: Type.Array(ExecutableSchema) },
      { additionalProperties: false },
    ),
    kinds: Type.Object(
      { added: Type.Array(ComponentKindSchema), removed: Type.Array(ComponentKindSchema) },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
export type PermissionDiff = Static<typeof PermissionDiffSchema>;

/**
 * What may run now: the current revision's declarations that the reviewed scope covers. Equal to
 * the current scope when the plugin is reviewed.
 */
export const AllowedScopeSchema = Type.Object(
  {
    capabilities: Type.Array(CapabilityDeclarationSchema),
    hooks: Type.Array(HookDeclarationSchema),
    executables: Type.Array(ExecutableSchema),
    kinds: Type.Array(ComponentKindSchema),
  },
  { additionalProperties: false },
);
export type AllowedScope = Static<typeof AllowedScopeSchema>;

/**
 * A plugin's review state. `needs-review` means the current revision asks for something the
 * reviewed scope does not cover; a narrower scope (or a changed purpose text) stays `reviewed`
 * even though `permissionsHash` then differs from `reviewedHash`.
 */
export const PluginReviewStatusSchema = Type.Object(
  {
    state: Type.Union([Type.Literal('reviewed'), Type.Literal('needs-review')]),
    /** The current revision's hash (C3). */
    permissionsHash: Sha256Schema,
    /** The reviewed scope's hash; absent while no review is recorded (baseline scope). */
    reviewedHash: Type.Optional(Sha256Schema),
    reviewedRevision: Type.Optional(Type.String()),
    /** Current minus reviewed. */
    diff: PermissionDiffSchema,
    allowed: AllowedScopeSchema,
  },
  { additionalProperties: false },
);
export type PluginReviewStatus = Static<typeof PluginReviewStatusSchema>;

/** Executables and endpoints the user should look at before confirming an install or update. */
export const InstallReviewSchema = Type.Object(
  {
    stdio: Type.Array(
      Type.Object(
        { name: Type.String(), command: Type.String(), args: Type.Array(Type.String()) },
        { additionalProperties: false },
      ),
    ),
    urls: Type.Array(
      Type.Object({ name: Type.String(), url: Type.String() }, { additionalProperties: false }),
    ),
    scripts: Type.Array(Type.String()),
    /** The Atd runtime, when there is one. Only `local` and `agent` sources may run trusted (D6). */
    runtime: Type.Optional(
      Type.Object(
        {
          entry: RelPathSchema,
          activation: Type.Array(RuntimeActivationSchema),
          resident: Type.Boolean(),
          trustedEligible: Type.Boolean(),
        },
        { additionalProperties: false },
      ),
    ),
    capabilities: Type.Array(CapabilityDeclarationSchema),
    hooks: Type.Array(HookDeclarationSchema),
    /** Every `net.fetch` host, sorted. */
    netHosts: Type.Array(Type.String()),
    /** `net.fetch` declares `*` (C6): any internet host; show it prominently. */
    anyHost: Type.Boolean(),
    executables: Type.Array(ExecutableSchema),
  },
  { additionalProperties: false },
);
export type InstallReview = Static<typeof InstallReviewSchema>;

/** The permission part of a preview: the new hash and what changes against the reviewed scope. */
export const PreviewPermissionsSchema = Type.Object(
  {
    hash: Sha256Schema,
    /** Against the reviewed scope for an update; against nothing for a new plugin. */
    diff: PermissionDiffSchema,
    /** After confirming, the new revision waits for a review (updates only). */
    needsReview: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type PreviewPermissions = Static<typeof PreviewPermissionsSchema>;
