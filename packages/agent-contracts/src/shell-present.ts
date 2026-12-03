import { Type, type Static } from 'typebox';
import { RuntimeIdSchema } from './app-identity.js';
import { Identifier } from './identifiers.js';
import { McpApprovalRequestResultSchema } from './mcp-approvals.js';
import { McpServerIdSchema } from './mcp.js';
import { PluginIdSchema } from './plugins.js';

/**
 * Interface the service asks the app to present for work that started outside it, on the shell's
 * own control stream:
 * 1. service → shell `shell.present`: one request, sent only to a connection that declared shell
 *    modules (`capability.declare`), which only the shell's connection can;
 * 2. shell → service `shell.presented`: its one answer, accepted only from the connection the
 *    request went to.
 * The page's stream connections can never send these frames: the shell's relay forwards only
 * `subscribe` and `ping` from a page.
 *
 * Requests:
 * - `pluginReview`: open Settings on the install review of a preview the service made
 *   (`GET /v1/plugin-previews/:previewId`); nothing installs until the user confirms there;
 * - `plugin`: open Settings on an installed plugin's page;
 * - `mcpServer` and `pluginTrust`: the native confirmation `approval.request` shows, with the same
 *   subject and the same answer.
 * Opening Settings answers `{ shown }`; a confirmation answers `McpApprovalRequestResult`. With no
 * shell connected, or no answer in time, the service answers `{ shown: false }`, or
 * `{ approved: false, reason: 'unavailable' }` for a confirmation.
 */

/** A preview id as plugin-kit's installer makes them (`readPreview`). */
export const PluginPreviewIdSchema = Type.String({ pattern: '^[A-Za-z0-9-]{1,64}$' });

export const ShellPresentRequestSchema = Type.Union([
  Type.Object(
    { kind: Type.Literal('pluginReview'), previewId: PluginPreviewIdSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal('plugin'), pluginId: PluginIdSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal('mcpServer'), serverId: McpServerIdSchema },
    { additionalProperties: false },
  ),
  // The id the trust routes take (`PluginTrustRequest`), which `approval.request` checks too.
  Type.Object(
    { kind: Type.Literal('pluginTrust'), pluginId: RuntimeIdSchema },
    { additionalProperties: false },
  ),
]);
export type ShellPresentRequest = Static<typeof ShellPresentRequestSchema>;

/** The answer to `pluginReview` and `plugin`: whether Settings opened on it. */
export const ShellShownSchema = Type.Object(
  { shown: Type.Boolean() },
  { additionalProperties: false },
);
export type ShellShown = Static<typeof ShellShownSchema>;

/** Service → shell: one request to present. */
export const ShellPresentFrameSchema = Type.Object(
  { type: Type.Literal('shell.present'), id: Identifier, request: ShellPresentRequestSchema },
  { additionalProperties: false },
);
export type ShellPresentFrame = Static<typeof ShellPresentFrameSchema>;

/** Shell → service: the answer to one request; the service checks it against the request's kind. */
export const ShellPresentedFrameSchema = Type.Object(
  {
    type: Type.Literal('shell.presented'),
    id: Identifier,
    result: Type.Union([ShellShownSchema, McpApprovalRequestResultSchema]),
  },
  { additionalProperties: false },
);
export type ShellPresentedFrame = Static<typeof ShellPresentedFrameSchema>;

/**
 * `POST /v1/admin/approvals/mcp/:serverId/request` and
 * `POST /v1/admin/approvals/plugin-trust/:id/request` [shell]: `agent-service approve` asks the
 * app to show its native confirmation (`mcpServer`, `pluginTrust`) and waits for the user's answer
 * there. These routes grant nothing: the shell approves through the approve routes, as for a
 * request from the page. With no shell connected they answer `shown: false` at once, and only a
 * `y` typed on an interactive terminal can approve.
 */
export const ApprovalPromptResponseSchema = Type.Union([
  Type.Object({ shown: Type.Literal(false) }, { additionalProperties: false }),
  Type.Object(
    { shown: Type.Literal(true), result: McpApprovalRequestResultSchema },
    { additionalProperties: false },
  ),
]);
export type ApprovalPromptResponse = Static<typeof ApprovalPromptResponseSchema>;
