import { Type, type Static } from 'typebox';
import { Identifier } from './identifiers.js';
import { PluginOpenContextSchema, PluginOpenTargetSchema } from './plugin-ui-targets.js';
import { ResourceRefSchema } from './resources.js';
import { VIEW_MESSAGE_MAX } from './views.js';

/**
 * Input and answer schemas of the capability ops the app capability set (`app-capability-ops.ts`)
 * does not already define: visible agent tasks, `net.fetch`, notifications, status and
 * plugin-scoped resources. The files, clipboard, selection and links ops are in
 * `capabilities-shell-ops.ts`.
 */

const BASE64_PATTERN = '^[A-Za-z0-9+/]*={0,2}$';
/** A base64 string of at most `maxBytes` decoded bytes. */
export const capabilityBase64 = (maxBytes: number) =>
  Type.String({ maxLength: Math.ceil(maxBytes / 3) * 4, pattern: BASE64_PATTERN });
const Base64 = capabilityBase64;

/** An op that takes or answers nothing. */
export const CapabilityEmptySchema = Type.Object({}, { additionalProperties: false });

/** `agent.tasks.create` and `agent.tasks.continue` answer with the task and run they started. */
export const AgentTaskRefSchema = Type.Object(
  { taskId: Identifier, runId: Identifier },
  { additionalProperties: false },
);
export type AgentTaskRef = Static<typeof AgentTaskRefSchema>;

/** `agent.tasks.continue`: a follow-up prompt for a task the same plugin created. */
export const AgentTaskContinueInputSchema = Type.Object(
  { taskId: Identifier, prompt: Type.String({ minLength: 1, maxLength: 100000 }) },
  { additionalProperties: false },
);
export type AgentTaskContinueInput = Static<typeof AgentTaskContinueInputSchema>;

/**
 * `agent.message`: the user's message from a plugin surface, sent while the user is engaged with
 * it. The host, never the surface, picks the task: a tool renderer's goes to its transcript's
 * task, an overlay's to the panel's current task or a new one, a `homeEmpty` surface's to a new
 * task; a settings surface cannot message. It answers with the task and run it reached.
 */
export const AgentMessageInputSchema = Type.Object(
  { text: Type.String({ minLength: 1, maxLength: VIEW_MESSAGE_MAX }) },
  { additionalProperties: false },
);
export type AgentMessageInput = Static<typeof AgentMessageInputSchema>;

/**
 * `ui.open` (C37): a runtime opens one of its plugin's own views or surfaces, only while a
 * `dispatch: 'runtime'` command of that plugin the user started is running. Embedded-only types
 * other than `overlay` are refused. The service announces it as `invalidate {scope: 'pluginOpen'}`.
 */
export const UiOpenInputSchema = Type.Object(
  { target: PluginOpenTargetSchema, context: Type.Optional(PluginOpenContextSchema) },
  { additionalProperties: false },
);
export type UiOpenInput = Static<typeof UiOpenInputSchema>;

/** Largest response body `net.fetch` returns, so the answer fits the default transport bound. */
export const NET_FETCH_MAX_BODY_BYTES = 2 * 1024 * 1024;

/**
 * `net.fetch`, proxied by the service for sandboxed runtimes without network access (D15): only
 * hosts the plugin declares are reached, redirects included, and only public addresses. `body` is
 * text or base64 bytes; GET and HEAD carry none. The request carries no cookies or credentials
 * but the headers the plugin sets, and a redirect to another origin drops `authorization` and
 * `cookie`. `host`, `content-length` and other transport headers are refused.
 */
export const NetFetchInputSchema = Type.Object(
  {
    url: Type.String({ minLength: 1, maxLength: 2048, pattern: '^https?://' }),
    method: Type.Optional(
      Type.Union([
        Type.Literal('GET'),
        Type.Literal('HEAD'),
        Type.Literal('POST'),
        Type.Literal('PUT'),
        Type.Literal('PATCH'),
        Type.Literal('DELETE'),
      ]),
    ),
    headers: Type.Optional(
      Type.Record(Type.String({ minLength: 1, maxLength: 256 }), Type.String({ maxLength: 8192 }), {
        maxProperties: 64,
      }),
    ),
    body: Type.Optional(
      Type.Union([
        Type.Object(
          { text: Type.String({ maxLength: NET_FETCH_MAX_BODY_BYTES }) },
          { additionalProperties: false },
        ),
        Type.Object({ base64: Base64(NET_FETCH_MAX_BODY_BYTES) }, { additionalProperties: false }),
      ]),
    ),
  },
  { additionalProperties: false },
);
export type NetFetchInput = Static<typeof NetFetchInputSchema>;

/** The response; `url` is the final URL after redirects. */
export const NetFetchOutputSchema = Type.Object(
  {
    url: Type.String({ maxLength: 2048 }),
    status: Type.Integer({ minimum: 100, maximum: 599 }),
    headers: Type.Record(Type.String({ maxLength: 256 }), Type.String({ maxLength: 8192 }), {
      maxProperties: 128,
    }),
    bodyBase64: Base64(NET_FETCH_MAX_BODY_BYTES),
  },
  { additionalProperties: false },
);
export type NetFetchOutput = Static<typeof NetFetchOutputSchema>;

/**
 * `notifications.show`: a plugin notice through the user's notification preferences
 * (`plugin-notices.ts`). A notice with the same `tag` replaces the plugin's earlier one. It answers
 * once the notice is queued; whether a notification appears is the shell's decision.
 */
export const NotificationShowInputSchema = Type.Object(
  {
    title: Type.String({ minLength: 1, maxLength: 256 }),
    body: Type.Optional(Type.String({ maxLength: 2000 })),
    tag: Type.Optional(Identifier),
  },
  { additionalProperties: false },
);
export type NotificationShowInput = Static<typeof NotificationShowInputSchema>;

/**
 * `status.set`: the plugin's menu bar status item (`status-items.ts`), as short text and an SF
 * Symbol name the shell checks, and the plugin's own command (an unqualified item name) a click
 * runs. Each call replaces the whole item; without text and symbol it clears it.
 */
export const StatusSetInputSchema = Type.Object(
  {
    text: Type.Optional(Type.String({ maxLength: 64 })),
    symbol: Type.Optional(Type.String({ minLength: 1, maxLength: 128, pattern: '^[a-z0-9.]+$' })),
    command: Type.Optional(
      Type.String({ minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' }),
    ),
  },
  { additionalProperties: false },
);
export type StatusSetInput = Static<typeof StatusSetInputSchema>;

/** Largest resource `resources.read` returns or `resources.write` stores, in bytes. */
export const CAPABILITY_RESOURCE_MAX_BYTES = 2 * 1024 * 1024;

/** `resources.read`: a resource of the caller's own scope (its plugin or its task). */
export const ResourceReadInputSchema = Type.Object(
  { resourceId: Identifier },
  { additionalProperties: false },
);
export type ResourceReadInput = Static<typeof ResourceReadInputSchema>;

export const ResourceReadOutputSchema = Type.Object(
  { resource: ResourceRefSchema, bytesBase64: Base64(CAPABILITY_RESOURCE_MAX_BYTES) },
  { additionalProperties: false },
);
export type ResourceReadOutput = Static<typeof ResourceReadOutputSchema>;

/** `resources.write`: stores bytes as a new resource owned by the caller; answers its ref. */
export const ResourceWriteInputSchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 255 }),
    mime: Type.String({ minLength: 1, maxLength: 100 }),
    bytesBase64: Base64(CAPABILITY_RESOURCE_MAX_BYTES),
  },
  { additionalProperties: false },
);
export type ResourceWriteInput = Static<typeof ResourceWriteInputSchema>;
