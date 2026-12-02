import {
  ComponentKindSchema,
  HookDeclarationSchema,
  HookEventSchema,
  HookModeSchema,
  HookScopeSchema,
} from '@atd/plugin-kit/model';
import { Type, type Static } from 'typebox';
import {
  CapabilityModuleIdSchema,
  CapabilityOpIdSchema,
  CapabilityTierSchema,
} from './capabilities.js';
import {
  CapabilityConsentDecisionSchema,
  CapabilityConsentSubjectSchema,
  CapabilityPendingRequestSchema,
  PermissionsHashSchema,
} from './capabilities-consents.js';
import { PluginIdSchema } from './plugins.js';

/**
 * The renderer's side of plugin consent (plan T0.10): what a plugin may use, grouped by tier, with
 * the user's answers, for the install preview, the consent dialog and the plugin page's
 * Permissions section. Purposes arrive localized for the UI language. Consents stay per module
 * (plus per subject, such as an MCP tool), as the capability ledger keeps them (C13); the resident
 * grant is a plugin state field, asked in the same dialog (C12).
 *
 * Routes (renderer):
 * - `GET  /v1/plugins/:id/permissions`              → PluginPermissionsOverview
 * - `POST /v1/plugins/:id/consents`                 PluginConsentAllowRequest → overview
 * - `POST /v1/plugins/:id/consents/revoke`          PluginConsentRevokeRequest → overview
 * - `PUT  /v1/plugins/:id/resident`                 PluginResidentRequest → overview
 * - `GET  /v1/plugin-consents/pending`              → PluginConsentPendingResponse
 * - `POST /v1/plugin-consents/requests/:requestId`  CapabilityConsentAnswer → { answered: true }
 * - `PUT  /v1/plugin-consents/presence/:clientId`   → PluginConsentPresence
 * - `DELETE /v1/plugin-consents/presence/:clientId` → { left: true }
 *
 * A window that can show the consent dialog holds a presence lease (renewed every
 * `PLUGIN_CONSENT_PRESENCE_RENEW_MS` while it is visible, dropped when it hides); while one is
 * live, a plugin call that needs consent waits for the answer instead of being refused with a
 * `consentNeeded` notice. Consent writes announce the `pluginConsents` invalidation scope; an
 * allow whose `permissionsHash` is no longer the plugin's is a 409.
 */

/** How long a presence lease lasts without renewal. */
export const PLUGIN_CONSENT_PRESENCE_TTL_MS = 30_000;
/** How often a visible window renews its lease. */
export const PLUGIN_CONSENT_PRESENCE_RENEW_MS = 10_000;

/**
 * A module consent as the plugin page shows it: `granted` covers every op and host the plugin
 * now declares (and the user reviewed); `partial` is a grant an update outgrew, which asks again
 * for the rest; `denied` and `none` (never answered, or revoked) grant nothing.
 */
export const PluginConsentStateSchema = Type.Union([
  Type.Literal('granted'),
  Type.Literal('partial'),
  Type.Literal('denied'),
  Type.Literal('none'),
]);
export type PluginConsentState = Static<typeof PluginConsentStateSchema>;

/** One declared op of a module, with the plugin's purpose in the UI language. */
export const PluginOpPermissionSchema = Type.Object(
  {
    op: CapabilityOpIdSchema,
    tier: CapabilityTierSchema,
    purpose: Type.String({ maxLength: 4000 }),
    /** `net.fetch` hosts; `*` means any internet host (C6). */
    hosts: Type.Optional(Type.Array(Type.String({ maxLength: 253 }), { maxItems: 64 })),
    /** False while an update added it and the user has not accepted the review yet. */
    reviewed: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type PluginOpPermission = Static<typeof PluginOpPermissionSchema>;

/** Every op a plugin declares of one module: the unit a consent covers. */
export const PluginModulePermissionSchema = Type.Object(
  {
    kind: Type.Literal('module'),
    module: CapabilityModuleIdSchema,
    /** The strongest tier of its ops. */
    tier: CapabilityTierSchema,
    ops: Type.Array(PluginOpPermissionSchema, { minItems: 1, maxItems: 64 }),
    /** `net.fetch` declares `*` (C6): shown prominently. */
    anyHost: Type.Boolean(),
    /** Installed plugins, `grant` and `sensitive` modules: the user's answer. */
    consent: Type.Optional(PluginConsentStateSchema),
    /** Answers for subjects inside the module (MCP tools), asked when first used. */
    subjects: Type.Array(
      Type.Object(
        { subject: CapabilityConsentSubjectSchema, decision: CapabilityConsentDecisionSchema },
        { additionalProperties: false },
      ),
      { maxItems: 256 },
    ),
  },
  { additionalProperties: false },
);
export type PluginModulePermission = Static<typeof PluginModulePermissionSchema>;

/** One hook subscription; turning the plugin on is its consent (hooks have no ledger record). */
export const PluginHookPermissionSchema = Type.Object(
  {
    kind: Type.Literal('hook'),
    event: HookEventSchema,
    mode: HookModeSchema,
    scopes: Type.Optional(Type.Array(HookScopeSchema, { maxItems: 3 })),
    tier: Type.Union([Type.Literal('grant'), Type.Literal('sensitive')]),
    reviewed: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type PluginHookPermission = Static<typeof PluginHookPermissionSchema>;

/** `runtime.resident: true` (C12): keep the runtime running; a grant, but not a capability op. */
export const PluginResidentPermissionSchema = Type.Object(
  { kind: Type.Literal('resident'), tier: Type.Literal('grant'), granted: Type.Boolean() },
  { additionalProperties: false },
);
export type PluginResidentPermission = Static<typeof PluginResidentPermissionSchema>;

export const PluginPermissionEntrySchema = Type.Union([
  PluginModulePermissionSchema,
  PluginHookPermissionSchema,
  PluginResidentPermissionSchema,
]);
export type PluginPermissionEntry = Static<typeof PluginPermissionEntrySchema>;

export const PluginPermissionGroupSchema = Type.Object(
  { tier: CapabilityTierSchema, entries: Type.Array(PluginPermissionEntrySchema) },
  { additionalProperties: false },
);
export type PluginPermissionGroup = Static<typeof PluginPermissionGroupSchema>;

/**
 * One row of "Changes since you approved": a capability op, hook, executable entry point or item
 * kind the current revision adds, drops or changes against the reviewed scope. `from`/`to` are
 * the `net.fetch` hosts before and after; `hook` is the declaration shown.
 */
export const PluginPermissionChangeSchema = Type.Object(
  {
    section: Type.Union([
      Type.Literal('permissions'),
      Type.Literal('hooks'),
      Type.Literal('code'),
      Type.Literal('kinds'),
    ]),
    change: Type.Union([Type.Literal('added'), Type.Literal('removed'), Type.Literal('changed')]),
    /** Op id, hook event, executable (`runtime:<entry>`, `tool:<name>`, …) or item kind. */
    id: Type.String({ maxLength: 512 }),
    tier: Type.Optional(CapabilityTierSchema),
    purpose: Type.Optional(Type.String({ maxLength: 4000 })),
    from: Type.Optional(Type.Array(Type.String({ maxLength: 253 }))),
    to: Type.Optional(Type.Array(Type.String({ maxLength: 253 }))),
    hook: Type.Optional(HookDeclarationSchema),
    kind: Type.Optional(ComponentKindSchema),
  },
  { additionalProperties: false },
);
export type PluginPermissionChange = Static<typeof PluginPermissionChangeSchema>;

/** What turning the plugin on has to ask, empty when it can turn on without the dialog. */
export const PluginConsentAskSchema = Type.Object(
  {
    /** Consent modules without a grant that covers what they now declare. */
    modules: Type.Array(CapabilityModuleIdSchema, { uniqueItems: true }),
    /** Its runtime asks to keep running and the user has not allowed it. */
    resident: Type.Boolean(),
    /** It subscribes `grant` or `sensitive` hooks, which run once it is on. */
    hooks: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type PluginConsentAsk = Static<typeof PluginConsentAskSchema>;

/** An installed plugin's permissions with the user's answers. */
export const PluginPermissionsOverviewSchema = Type.Object(
  {
    pluginId: PluginIdSchema,
    pluginName: Type.String({ minLength: 1, maxLength: 256 }),
    enabled: Type.Boolean(),
    permissionsHash: PermissionsHashSchema,
    groups: Type.Array(PluginPermissionGroupSchema, { maxItems: 4 }),
    /** Declared op ids and hook events this build does not know; they grant nothing. */
    unsupported: Type.Array(Type.String({ maxLength: 128 })),
    ask: PluginConsentAskSchema,
    /** Its waiting requests, oldest first, purposes localized. */
    pending: Type.Array(CapabilityPendingRequestSchema),
    /** While it waits for re-review: what the update changes. Empty otherwise. */
    changes: Type.Array(PluginPermissionChangeSchema),
  },
  { additionalProperties: false },
);
export type PluginPermissionsOverview = Static<typeof PluginPermissionsOverviewSchema>;

/**
 * Grants the named modules their whole current scope, as the dialog showed it for
 * `permissionsHash` (409 when the plugin changed since), and the resident grant when `resident`.
 */
export const PluginConsentAllowRequestSchema = Type.Object(
  {
    permissionsHash: PermissionsHashSchema,
    modules: Type.Array(CapabilityModuleIdSchema, { maxItems: 16, uniqueItems: true }),
    resident: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type PluginConsentAllowRequest = Static<typeof PluginConsentAllowRequestSchema>;

/** Forgets a module consent (or one subject's), ending its calls; the next use asks again. */
export const PluginConsentRevokeRequestSchema = Type.Object(
  {
    module: CapabilityModuleIdSchema,
    subject: Type.Optional(CapabilityConsentSubjectSchema.properties.key),
  },
  { additionalProperties: false },
);
export type PluginConsentRevokeRequest = Static<typeof PluginConsentRevokeRequestSchema>;

/** Allows or withdraws keeping the runtime running (C12); only for `runtime.resident: true`. */
export const PluginResidentRequestSchema = Type.Object(
  { granted: Type.Boolean() },
  { additionalProperties: false },
);
export type PluginResidentRequest = Static<typeof PluginResidentRequestSchema>;

/** Every waiting request of every plugin, oldest first, purposes localized. */
export const PluginConsentPendingResponseSchema = Type.Object(
  { requests: Type.Array(CapabilityPendingRequestSchema) },
  { additionalProperties: false },
);
export type PluginConsentPendingResponse = Static<typeof PluginConsentPendingResponseSchema>;

/** A renewed presence lease. */
export const PluginConsentPresenceSchema = Type.Object(
  { ttlMs: Type.Integer({ minimum: 1 }) },
  { additionalProperties: false },
);
export type PluginConsentPresence = Static<typeof PluginConsentPresenceSchema>;
