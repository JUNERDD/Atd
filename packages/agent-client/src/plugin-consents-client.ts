import {
  parse,
  PluginConsentPendingResponseSchema,
  PluginConsentPresenceSchema,
  PluginDetailSchema,
  PluginPermissionsOverviewSchema,
  type CapabilityConsentAnswer,
  type PluginConsentAllowRequest,
  type PluginConsentPendingResponse,
  type PluginConsentPresence,
  type PluginConsentRevokeRequest,
  type PluginDetail,
  type PluginPermissionsOverview,
  type PluginReviewAcceptRequest,
} from '@atd/agent-contracts';
import { Type } from 'typebox';
import { manageRequest } from './manage-request.js';
import type { AgentClientOptions } from './types.js';

/**
 * The consent UI's routes (agent-contracts plugin-consent-ui.ts): a plugin's permissions by tier,
 * what the consent dialog allowed, revoking a consent, the resident grant, waiting requests and
 * the settings window's presence lease, plus accepting a re-review (plugins.ts). Plugin ids
 * contain `:`, so path segments are URL-encoded; responses are validated against the contract.
 */

const AnsweredSchema = Type.Object(
  { answered: Type.Literal(true) },
  { additionalProperties: false },
);
const LeftSchema = Type.Object({ left: Type.Literal(true) }, { additionalProperties: false });

const pluginPath = (id: string) => `/v1/plugins/${encodeURIComponent(id)}`;
const presencePath = (clientId: string) =>
  `/v1/plugin-consents/presence/${encodeURIComponent(clientId)}`;
const overview = (json: unknown) => parse(PluginPermissionsOverviewSchema, json);

/** A plugin's permissions by tier with the user's answers and what turning it on must ask. */
export function getPluginPermissions(
  options: AgentClientOptions,
  id: string,
  fetchImpl?: typeof fetch,
): Promise<PluginPermissionsOverview> {
  return manageRequest(
    options,
    `${pluginPath(id)}/permissions`,
    'GET',
    undefined,
    overview,
    fetchImpl,
  );
}

/** Records what the consent dialog allowed; a 409 when the permissions changed since shown. */
export function allowPluginConsents(
  options: AgentClientOptions,
  input: { id: string } & PluginConsentAllowRequest,
  fetchImpl?: typeof fetch,
): Promise<PluginPermissionsOverview> {
  const { id, ...body } = input;
  return manageRequest(options, `${pluginPath(id)}/consents`, 'POST', body, overview, fetchImpl);
}

/** Withdraws a module consent (or one subject's answer); the next use asks again. */
export function revokePluginConsent(
  options: AgentClientOptions,
  input: { id: string } & PluginConsentRevokeRequest,
  fetchImpl?: typeof fetch,
): Promise<PluginPermissionsOverview> {
  const { id, ...body } = input;
  return manageRequest(
    options,
    `${pluginPath(id)}/consents/revoke`,
    'POST',
    body,
    overview,
    fetchImpl,
  );
}

/** Allows or withdraws keeping a resident plugin running in the background (C12). */
export function setPluginResident(
  options: AgentClientOptions,
  input: { id: string; granted: boolean },
  fetchImpl?: typeof fetch,
): Promise<PluginPermissionsOverview> {
  return manageRequest(
    options,
    `${pluginPath(input.id)}/resident`,
    'PUT',
    { granted: input.granted },
    overview,
    fetchImpl,
  );
}

/** Accepts the installed revision's whole scope as reviewed, named as the page showed it. */
export function acceptPluginReview(
  options: AgentClientOptions,
  input: { id: string } & PluginReviewAcceptRequest,
  fetchImpl?: typeof fetch,
): Promise<PluginDetail> {
  const { id, ...body } = input;
  return manageRequest(
    options,
    `${pluginPath(id)}/review/accept`,
    'POST',
    body,
    (json) => parse(PluginDetailSchema, json),
    fetchImpl,
  );
}

/** Every plugin call waiting for the user's answer, oldest first. */
export function pendingPluginConsents(
  options: AgentClientOptions,
  fetchImpl?: typeof fetch,
): Promise<PluginConsentPendingResponse> {
  return manageRequest(
    options,
    '/v1/plugin-consents/pending',
    'GET',
    undefined,
    (json) => parse(PluginConsentPendingResponseSchema, json),
    fetchImpl,
  );
}

/** Answers one waiting request; a 404 when it no longer waits. */
export function answerPluginConsent(
  options: AgentClientOptions,
  input: { requestId: string } & CapabilityConsentAnswer,
  fetchImpl?: typeof fetch,
): Promise<{ answered: true }> {
  return manageRequest(
    options,
    `/v1/plugin-consents/requests/${encodeURIComponent(input.requestId)}`,
    'POST',
    { decision: input.decision },
    (json) => parse(AnsweredSchema, json),
    fetchImpl,
  );
}

/** Renews the settings window's lease: while it lives, plugin calls may wait for an answer. */
export function enterConsentPresence(
  options: AgentClientOptions,
  clientId: string,
  fetchImpl?: typeof fetch,
): Promise<PluginConsentPresence> {
  return manageRequest(
    options,
    presencePath(clientId),
    'PUT',
    {},
    (json) => parse(PluginConsentPresenceSchema, json),
    fetchImpl,
  );
}

/** Ends the settings window's lease when it hides or closes. */
export function leaveConsentPresence(
  options: AgentClientOptions,
  clientId: string,
  fetchImpl?: typeof fetch,
): Promise<{ left: true }> {
  return manageRequest(
    options,
    presencePath(clientId),
    'DELETE',
    undefined,
    (json) => parse(LeftSchema, json),
    fetchImpl,
  );
}
