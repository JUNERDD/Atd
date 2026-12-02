import { Type, type Static } from 'typebox';
import {
  CapabilityHostPatternSchema,
  CapabilityModuleIdSchema,
  CapabilityOpIdSchema,
  CapabilityPluginConsumerSchema,
  CapabilityTierSchema,
} from './capabilities.js';
import { Identifier } from './identifiers.js';
import { PluginIdSchema } from './plugins.js';

/**
 * Plugin consents and the requests waiting for one (design §3 "等待中的请求"). Both persist in the
 * service's capability ledger, so a pending request survives a service restart until it is
 * answered or expires. A consent belongs to one plugin and one module (or one subject inside a
 * module, such as an MCP tool its server guards) and is bound to the plugin's permissions hash
 * (cross-contract C3): while the plugin's current hash differs, it authorizes only the scope it
 * recorded, never anything a newer declaration added.
 */

/** How long a pending request waits for an answer before it is dropped and its callers denied. */
export const CAPABILITY_PENDING_TTL_MS = 5 * 60 * 1000;

/** C3: the lowercase hex SHA-256 plugin-kit computes over a plugin's permissions; opaque here. */
export const PermissionsHashSchema = Type.String({ pattern: '^[0-9a-f]{64}$' });
export type PermissionsHash = Static<typeof PermissionsHashSchema>;

/**
 * A consent subject inside a module, named by the module's host: `key` is stable (an MCP server
 * and tool), `label` is what the prompt shows.
 */
export const CapabilityConsentSubjectSchema = Type.Object(
  {
    key: Type.String({ minLength: 1, maxLength: 512 }),
    label: Type.String({ minLength: 1, maxLength: 256 }),
  },
  { additionalProperties: false },
);
export type CapabilityConsentSubject = Static<typeof CapabilityConsentSubjectSchema>;

/**
 * What a consent covers: the module's ops the plugin declared (and the user had reviewed) when it
 * was asked, and for `net.fetch` the declared host patterns.
 */
export const CapabilityConsentScopeSchema = Type.Object(
  {
    ops: Type.Array(CapabilityOpIdSchema, { minItems: 1, maxItems: 64, uniqueItems: true }),
    hosts: Type.Optional(
      Type.Array(CapabilityHostPatternSchema, { maxItems: 256, uniqueItems: true }),
    ),
  },
  { additionalProperties: false },
);
export type CapabilityConsentScope = Static<typeof CapabilityConsentScopeSchema>;

export const CapabilityConsentDecisionSchema = Type.Union([
  Type.Literal('granted'),
  Type.Literal('denied'),
]);
export type CapabilityConsentDecision = Static<typeof CapabilityConsentDecisionSchema>;

/**
 * The user's answer for one plugin and module (and subject). `tier` is the highest tier of the
 * ops it covers, for display. A denial stands whatever the plugin's hash; a grant covers every op
 * while `permissionsHash` is the plugin's current hash and only `scope` otherwise. A module or
 * subject without a record was never answered.
 */
export const CapabilityConsentSchema = Type.Object(
  {
    pluginId: PluginIdSchema,
    module: CapabilityModuleIdSchema,
    subject: Type.Optional(CapabilityConsentSubjectSchema),
    decision: CapabilityConsentDecisionSchema,
    tier: CapabilityTierSchema,
    permissionsHash: PermissionsHashSchema,
    scope: CapabilityConsentScopeSchema,
    decidedAt: Type.String(),
  },
  { additionalProperties: false },
);
export type CapabilityConsent = Static<typeof CapabilityConsentSchema>;

/** One declared op of the module as the prompt shows it, with the plugin's stated purpose. */
export const CapabilityPurposeSchema = Type.Object(
  {
    op: CapabilityOpIdSchema,
    /** Plain text or a `%key%` reference into the plugin's locale files (C2). */
    purpose: Type.String({ maxLength: 2000 }),
  },
  { additionalProperties: false },
);
export type CapabilityPurpose = Static<typeof CapabilityPurposeSchema>;

/**
 * A consent request waiting for the user. At most one waits per plugin, module and subject; later
 * calls join it. It records the scope and hash the user is shown, and answering it stores exactly
 * that, so a plugin updated meanwhile never gets the newer scope from the old prompt. `op` and
 * `consumer` name the call that raised it. It expires at `expiresAt`
 * (`CAPABILITY_PENDING_TTL_MS` after `createdAt`); a request raised while no window could ask
 * still waits here for the user to answer from Atd.
 */
export const CapabilityPendingRequestSchema = Type.Object(
  {
    id: Identifier,
    pluginId: PluginIdSchema,
    pluginName: Type.String({ minLength: 1, maxLength: 256 }),
    module: CapabilityModuleIdSchema,
    subject: Type.Optional(CapabilityConsentSubjectSchema),
    op: CapabilityOpIdSchema,
    consumer: CapabilityPluginConsumerSchema,
    tier: CapabilityTierSchema,
    scope: CapabilityConsentScopeSchema,
    purposes: Type.Array(CapabilityPurposeSchema, { maxItems: 64 }),
    permissionsHash: PermissionsHashSchema,
    createdAt: Type.String(),
    expiresAt: Type.String(),
  },
  { additionalProperties: false },
);
export type CapabilityPendingRequest = Static<typeof CapabilityPendingRequestSchema>;

/** The user's answer to a pending request. */
export const CapabilityConsentAnswerSchema = Type.Object(
  { decision: CapabilityConsentDecisionSchema },
  { additionalProperties: false },
);
export type CapabilityConsentAnswer = Static<typeof CapabilityConsentAnswerSchema>;
