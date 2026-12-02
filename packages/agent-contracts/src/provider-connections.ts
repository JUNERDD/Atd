import { Type, type Static } from 'typebox';
import { Identifier } from './identifiers.js';
import { ChatGPTConsentSchema, ChatGPTUsageLimitErrorSchema } from './chatgpt.js';
import { MAX_MODEL_ALIASES, ModelAliasSchema } from './model-aliases.js';
import {
  ContextTierSchema,
  CustomContextWindowSchema,
  ServiceModelDefinitionSchema,
  ThinkingLevelSchema,
} from './models.js';

/**
 * Provider connections as the service persists them: the secret-free metadata
 * in `connections.json` and the credential payload kept in the OS keyring.
 * `migratedAt` stays in the stored shape so data written by the 0.2.x desktop
 * import still loads; new connections record it as null.
 */

/**
 * Secret a provider connection stores in the OS keyring. It travels only in
 * create, connect and edit request bodies, never in a response.
 */
export const ProviderCredentialSchema = Type.Union([
  Type.Object(
    {
      type: Type.Literal('api_key'),
      key: Type.Optional(Type.String({ maxLength: 8192 })),
      env: Type.Optional(Type.Record(Type.String(), Type.String({ maxLength: 2048 }))),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('oauth'),
      access: Type.String({ maxLength: 8192 }),
      refresh: Type.String({ maxLength: 8192 }),
      expires: Type.Number(),
    },
    // OAuth credentials carry provider-owned registration and identity data.
    // Preserve it with the tokens so both the next read and refresh can use the full credential.
    { additionalProperties: true },
  ),
]);
export type ProviderCredential = Static<typeof ProviderCredentialSchema>;

/**
 * What a write that changes only model preferences (default model, thinking level, context
 * windows) leaves on its connection: the revision it produced and the usage identity it kept.
 */
export const PreferenceWriteSchema = Type.Object(
  {
    revision: Type.Integer({ minimum: 1 }),
    usageRevision: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);
export type PreferenceWrite = Static<typeof PreferenceWriteSchema>;

/** Metadata the service persists per provider connection; never a secret. */
export const ServiceConnectionSchema = Type.Object(
  {
    connectionId: Identifier,
    provider: Type.String({ minLength: 1, maxLength: 256 }),
    /** Optional UI plan identity; does not affect runtime, credentials, or configurationId. */
    presetId: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
    name: Type.String({ minLength: 1, maxLength: 120 }),
    baseUrl: Type.String({ maxLength: 2048 }),
    authType: Type.Union([
      Type.Literal('api_key'),
      Type.Literal('oauth'),
      Type.Literal('none'),
      Type.Literal('ambient'),
    ]),
    defaultModel: Type.String({ maxLength: 256 }),
    revision: Type.Integer({ minimum: 1 }),
    /** See `connectionUsageRevision`; absent until a preference-only write. */
    preferenceWrite: Type.Optional(PreferenceWriteSchema),
    connected: Type.Boolean(),
    hasCredential: Type.Boolean(),
    authNotice: Type.Optional(Type.String({ maxLength: 2000 })),
    accountLabel: Type.Optional(Type.String({ maxLength: 320 })),
    credentialCleanupPending: Type.Optional(Type.Boolean()),
    oauthProtocol: Type.Optional(Type.Literal('siwc')),
    /** Identity sign-in can succeed without permission to use the ChatGPT plan. */
    chatgptPlanEnabled: Type.Optional(Type.Boolean()),
    chatgptUsagePaused: Type.Optional(Type.Boolean()),
    chatgptUsagePauseReason: Type.Optional(ChatGPTUsageLimitErrorSchema),
    /** Missing on older connections: require the notice before further use. */
    chatgptConsent: Type.Optional(ChatGPTConsentSchema),
    configurationId: Type.String({ minLength: 1, maxLength: 256 }),
    verifiedModel: Type.String({ maxLength: 256 }),
    migratedAt: Type.Union([Type.String(), Type.Null()]),
    /*
     * The fields below are optional because records written before the service
     * owned connection editing lack them; absent means none. Responses always
     * carry them, filled by the service.
     */
    /** Non-secret provider options such as a region or deployment map. */
    options: Type.Optional(Type.Record(Type.String(), Type.String({ maxLength: 2048 }))),
    /** Allow usage queries to a plain-HTTP endpoint; off unless the user explicitly opts in. */
    allowInsecureUsage: Type.Optional(Type.Boolean()),
    /** Caller-defined models for custom endpoints. */
    customModels: Type.Optional(Type.Array(ServiceModelDefinitionSchema, { maxItems: 100 })),
    /** Last successful catalog refresh; absent until one succeeds for this configuration. */
    catalog: Type.Optional(Type.Array(ServiceModelDefinitionSchema, { maxItems: 10000 })),
    /** Why the last manual refresh failed; cleared by the next success. */
    catalogError: Type.Optional(Type.String({ maxLength: 2000 })),
    /**
     * Level for runs on this connection that name none; absent means each model's own default
     * (providers/default-thinking.ts).
     */
    defaultThinkingLevel: Type.Optional(ThinkingLevelSchema),
    /**
     * Context window tier per model id, holding only choices that differ from the model's default
     * tier; absent (or a missing model id) means the default.
     */
    contextTiers: Type.Optional(
      Type.Record(Type.String(), ContextTierSchema, {
        maxProperties: 10000,
        // Record key schemas are not validated; bound the model ids here.
        propertyNames: { minLength: 1, maxLength: 256 },
      }),
    ),
    /**
     * Context window the user set per model id. It takes precedence over the model's tier and
     * catalog window, for every provider; a missing model id means none is set.
     */
    contextWindows: Type.Optional(
      Type.Record(Type.String(), CustomContextWindowSchema, {
        maxProperties: 10000,
        propertyNames: { minLength: 1, maxLength: 256 },
      }),
    ),
  },
  { additionalProperties: false },
);
export type ServiceConnection = Static<typeof ServiceConnectionSchema>;

export const ServiceConnectionsFileSchema = Type.Object(
  {
    version: Type.Literal(1),
    defaultConnectionId: Type.Union([Identifier, Type.Null()]),
    connections: Type.Array(ServiceConnectionSchema, { maxItems: 100 }),
    defaultAliasId: Type.Optional(Type.Union([Identifier, Type.Null()])),
    aliases: Type.Optional(Type.Array(ModelAliasSchema, { maxItems: MAX_MODEL_ALIASES })),
  },
  { additionalProperties: false },
);
export type ServiceConnectionsFile = Static<typeof ServiceConnectionsFileSchema>;

/**
 * The identity of what a usage read of this connection sees (its credential, endpoint and plan),
 * which usage caches key on. It is the revision, except that a write changing only model
 * preferences keeps the previous identity through `preferenceWrite`; any later write advances the
 * revision past that record and so voids it. A write therefore changes the usage identity unless
 * it opts out, and a preference switch never refetches the allowance.
 */
export function connectionUsageRevision(
  connection: Pick<ServiceConnection, 'revision' | 'preferenceWrite'>,
): number {
  const kept = connection.preferenceWrite;
  return kept?.revision === connection.revision ? kept.usageRevision : connection.revision;
}
