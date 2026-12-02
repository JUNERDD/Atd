import {
  acceptPluginReview,
  allowPluginConsents,
  answerPluginConsent,
  enterConsentPresence,
  getPluginPermissions,
  leaveConsentPresence,
  pendingPluginConsents,
  revokePluginConsent,
  setPluginResident,
  type AgentClientOptions,
} from '@atd/agent-client';
import {
  CapabilityConsentAnswerSchema,
  Identifier,
  PluginConsentAllowRequestSchema,
  PluginConsentRevokeRequestSchema,
  PluginIdSchema,
  PluginReviewAcceptRequestSchema,
  type CapabilityConsentAnswer,
  type PluginConsentAllowRequest,
  type PluginConsentRevokeRequest,
  type PluginReviewAcceptRequest,
} from '@atd/agent-contracts';
import { Type, type Static } from 'typebox';

const allow = PluginConsentAllowRequestSchema.properties;
const revoke = PluginConsentRevokeRequestSchema.properties;
const review = PluginReviewAcceptRequestSchema.properties;

/**
 * Consent actions of the service bridge (agent-contracts plugin-consent-ui.ts). The main process
 * validates them here (as part of `ServiceRequestSchema`) before any value reaches a service URL;
 * the contract schemas bound the plugin id, modules, hashes and the request id.
 */
export const PluginConsentRequestSchema = Type.Union([
  Type.Object(
    { action: Type.Literal('pluginPermissions'), id: PluginIdSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal('pluginConsentsAllow'),
      id: PluginIdSchema,
      permissionsHash: allow.permissionsHash,
      modules: allow.modules,
      resident: allow.resident,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal('pluginConsentRevoke'),
      id: PluginIdSchema,
      module: revoke.module,
      subject: revoke.subject,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal('pluginResident'), id: PluginIdSchema, granted: Type.Boolean() },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal('pluginReviewAccept'),
      id: PluginIdSchema,
      revision: review.revision,
      permissionsHash: review.permissionsHash,
    },
    { additionalProperties: false },
  ),
  Type.Object({ action: Type.Literal('pluginConsentsPending') }, { additionalProperties: false }),
  Type.Object(
    {
      action: Type.Literal('pluginConsentAnswer'),
      requestId: Identifier,
      decision: CapabilityConsentAnswerSchema.properties.decision,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal('pluginConsentPresence'),
      clientId: Identifier,
      present: Type.Boolean(),
    },
    { additionalProperties: false },
  ),
]);
export type PluginConsentRequest = Static<typeof PluginConsentRequestSchema>;

/**
 * The consent half of the service bridge. Answers cross IPC as plain data, so the renderer
 * validates each DTO against the contract schemas (`plugin-consent-rows.ts`).
 */
export interface ServicePluginConsentBridge {
  /** `PluginPermissionsOverview`: the plugin's permissions by tier and what turning it on asks. */
  pluginPermissions: (id: string) => Promise<unknown>;
  /** Records what the consent dialog allowed; answers the new `PluginPermissionsOverview`. */
  allowPluginConsents: (input: { id: string } & PluginConsentAllowRequest) => Promise<unknown>;
  /** Withdraws a module consent; answers the new `PluginPermissionsOverview`. */
  revokePluginConsent: (input: { id: string } & PluginConsentRevokeRequest) => Promise<unknown>;
  /** Allows or withdraws keeping a resident plugin running; answers the overview. */
  setPluginResident: (id: string, granted: boolean) => Promise<unknown>;
  /** Accepts the installed revision's scope as reviewed; answers its `PluginDetail`. */
  acceptPluginReview: (input: { id: string } & PluginReviewAcceptRequest) => Promise<unknown>;
  /** `PluginConsentPendingResponse`: every plugin call waiting for an answer. */
  pluginConsentsPending: () => Promise<unknown>;
  /** Answers one waiting request. */
  answerPluginConsent: (
    requestId: string,
    decision: CapabilityConsentAnswer['decision'],
  ) => Promise<unknown>;
  /** Renews (`present`) or ends this window's lease to show consent prompts. */
  setConsentPresence: (clientId: string, present: boolean) => Promise<unknown>;
}

/** The consent bridge methods over the service bridge's transport. */
export function pluginConsentBridge(
  invoke: (request: PluginConsentRequest) => Promise<unknown>,
): ServicePluginConsentBridge {
  return {
    pluginPermissions: (id) => invoke({ action: 'pluginPermissions', id }),
    allowPluginConsents: (input) => invoke({ action: 'pluginConsentsAllow', ...input }),
    revokePluginConsent: (input) => invoke({ action: 'pluginConsentRevoke', ...input }),
    setPluginResident: (id, granted) => invoke({ action: 'pluginResident', id, granted }),
    acceptPluginReview: (input) => invoke({ action: 'pluginReviewAccept', ...input }),
    pluginConsentsPending: () => invoke({ action: 'pluginConsentsPending' }),
    answerPluginConsent: (requestId, decision) =>
      invoke({ action: 'pluginConsentAnswer', requestId, decision }),
    setConsentPresence: (clientId, present) =>
      invoke({ action: 'pluginConsentPresence', clientId, present }),
  };
}

/** Runs one validated consent action against the service. */
export function handlePluginConsentRequest(
  options: AgentClientOptions,
  request: PluginConsentRequest,
): Promise<unknown> {
  switch (request.action) {
    case 'pluginPermissions':
      return getPluginPermissions(options, request.id);
    case 'pluginConsentsAllow': {
      const { action: _action, ...input } = request;
      return allowPluginConsents(options, input);
    }
    case 'pluginConsentRevoke': {
      const { action: _action, ...input } = request;
      return revokePluginConsent(options, input);
    }
    case 'pluginResident':
      return setPluginResident(options, { id: request.id, granted: request.granted });
    case 'pluginReviewAccept': {
      const { action: _action, ...input } = request;
      return acceptPluginReview(options, input);
    }
    case 'pluginConsentsPending':
      return pendingPluginConsents(options);
    case 'pluginConsentAnswer':
      return answerPluginConsent(options, {
        requestId: request.requestId,
        decision: request.decision,
      });
    case 'pluginConsentPresence':
      return request.present
        ? enterConsentPresence(options, request.clientId)
        : leaveConsentPresence(options, request.clientId);
    default: {
      const _exhaustive: never = request;
      throw new Error(`Unsupported consent action: ${JSON.stringify(_exhaustive)}`);
    }
  }
}
