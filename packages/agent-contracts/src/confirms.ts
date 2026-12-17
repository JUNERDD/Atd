import { ComputerAccessScopeSchema } from './computer-access.js';
import { Type, type Static } from 'typebox';
import { ComputerEffectSchema } from './computer-actions.js';
import { Identifier } from './identifiers.js';
import { ForcedAskSchema } from './plugin-rules.js';
import { ShellAllowlistEntrySchema } from './shell.js';

/** A pending voice request stays click-only on every surface, even after hangup. */
export const VoiceApprovalSchema = Type.Enum(['action', 'pluginCommand', 'pluginTransfer']);
export type VoiceApproval = Static<typeof VoiceApprovalSchema>;
export const CONFIRM_DETAIL_CHARS = 200000;

/** A proposal for the person to edit in the task. Reviewing it never grants tool access. */
export const VoiceDraftSchema = Type.Object(
  {
    kind: Type.Enum(['mail', 'calendar', 'reminder']),
    target: Type.String({ minLength: 1, maxLength: 500 }),
    body: Type.String({ minLength: 1, maxLength: 10000 }),
  },
  { additionalProperties: false },
);

/**
 * Per-task approval tier. `manual` prompts for every guarded action; `auto` has a model review
 * each guarded action against the user's request and prompts only when the review flags it
 * (file work inside the task folder, web search or fetch, and the `app` tool need no review);
 * `always` never prompts.
 */
export const PermissionTierSchema = Type.Union([
  Type.Literal('manual'),
  Type.Literal('auto'),
  Type.Literal('always'),
]);
export type PermissionTier = Static<typeof PermissionTierSchema>;
/** The tier new installs start at; a stored setting always wins. */
export const DEFAULT_PERMISSION_TIER: PermissionTier = 'auto';

export const GrantLocationSchema = Type.Union([Type.Literal('inside'), Type.Literal('outside')]);
export type GrantLocation = Static<typeof GrantLocationSchema>;

/** Unit a permission decision applies to; session grants reuse the same scope. */
export const GrantScopeSchema = Type.Union([
  ComputerAccessScopeSchema,
  Type.Object(
    {
      tool: Type.Union([Type.Literal('read'), Type.Literal('write'), Type.Literal('edit')]),
      location: GrantLocationSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object({ tool: Type.Literal('bash') }, { additionalProperties: false }),
  Type.Object({ tool: Type.Literal('command') }, { additionalProperties: false }),
  // v1.1 additive: MCP per-operation scope. MCP approvals are allow_once/deny
  // only; a `session` answer downgrades to once and is never cached as a grant.
  Type.Object({ tool: Type.Literal('mcp') }, { additionalProperties: false }),
  // C1 additive: every network call of web_search / fetch_content. Session grants apply.
  Type.Object({ tool: Type.Literal('web') }, { additionalProperties: false }),
  // Create App: the `app` harness tool (build, diagnostics, call, list). Session grants apply.
  Type.Object({ tool: Type.Literal('app') }, { additionalProperties: false }),
  // Automations: the `automation` harness tool's saves, deletes and Run now. Always asked
  // (`askAlways`): a saved automation acts later without anyone present.
  Type.Object({ tool: Type.Literal('automation') }, { additionalProperties: false }),
  // Computer use: one effect on one revision of one registered target, so approving a page once
  // never becomes a session grant over the whole computer or an edited binding. The scope names no
  // delivery: it covers the action however the host delivers it, the foreground included.
  Type.Object(
    {
      tool: Type.Literal('computer'),
      bindingId: Identifier,
      revision: Type.Integer({ minimum: 1 }),
      effect: ComputerEffectSchema,
    },
    { additionalProperties: false },
  ),
  // C7: a task's call of a `grant` or `sensitive` capability op, keyed by its module
  // (`clipboard`, `selection`), so a session grant covers that module only. The module is a
  // capability module id (`capabilities.ts`), kept a plain pattern here.
  Type.Object(
    {
      tool: Type.Literal('capability'),
      module: Type.String({ minLength: 1, maxLength: 64, pattern: '^[a-z][a-z0-9]*$' }),
    },
    { additionalProperties: false },
  ),
  // Plugin tools (`plugin__<plugin>__<tool>`, plugin-system plan T4.8): any tool of one plugin, so
  // a session grant covers that plugin's tools only. The tier decides as for other tools.
  // `pluginName` is the plugin's display name as the run froze it, so a card can name it; the
  // grant key uses only the id.
  Type.Object(
    {
      tool: Type.Literal('plugin'),
      pluginId: Type.String({ minLength: 1, maxLength: 128 }),
      pluginName: Type.String({ minLength: 1, maxLength: 256 }),
    },
    { additionalProperties: false },
  ),
  // The agent's `plugin` tool building, publishing or restarting one agent-built plugin (plan
  // T9.1). Unlike `app`, no tier passes it unseen: a plugin's hooks, rules and instructions
  // change every later task. A session grant covers rebuilding that plugin only.
  Type.Object(
    {
      tool: Type.Literal('pluginBuild'),
      pluginId: Type.String({ minLength: 1, maxLength: 128 }),
      pluginName: Type.String({ minLength: 1, maxLength: 256 }),
    },
    { additionalProperties: false },
  ),
]);
export type GrantScope = Static<typeof GrantScopeSchema>;

/**
 * Stable identity of a scope, used as the key of the per-session grant set. A computer scope keys
 * by binding revision, so an approval never carries over to an edited binding.
 */
export function grantKey(scope: GrantScope): string {
  if (scope.tool === 'computerAccess') return `computerAccess:${JSON.stringify(scope)}`;
  if (scope.tool === 'computer')
    return `computer:${scope.bindingId}@${scope.revision}:${scope.effect}`;
  if (scope.tool === 'capability') return `capability:${scope.module}`;
  if (scope.tool === 'plugin') return `plugin:${scope.pluginId}`;
  if (scope.tool === 'pluginBuild') return `pluginBuild:${scope.pluginId}`;
  return 'location' in scope ? `${scope.tool}:${scope.location}` : scope.tool;
}

export const PermissionOutcomeSchema = Type.Union([
  Type.Literal('once'),
  Type.Literal('session'),
  Type.Literal('grant'),
  Type.Literal('tier'),
  // Allowed without a prompt because the `auto` tier's review judged the call safe.
  Type.Literal('reviewed'),
  Type.Literal('declined'),
]);
export type PermissionOutcome = Static<typeof PermissionOutcomeSchema>;

/**
 * What the `auto` tier's review said before a confirm: `flagged` with the reviewer's reason (in
 * the user's language; may be empty), or `unavailable` when no verdict came back.
 */
export const ConfirmReviewSchema = Type.Union([
  Type.Object(
    { outcome: Type.Literal('flagged'), reason: Type.String({ maxLength: 500 }) },
    { additionalProperties: false },
  ),
  Type.Object({ outcome: Type.Literal('unavailable') }, { additionalProperties: false }),
]);
export type ConfirmReview = Static<typeof ConfirmReviewSchema>;

/**
 * Pending human-in-the-loop request. `revision` guards replies: a reply whose
 * revision does not match the live request is rejected as stale.
 *
 * C1 additive: a bash `confirmation` may carry `allowlistEntry`, the entry the
 * service suggests adding to the user's shell allowlist (shell.ts); absent when
 * the command has no safe suggestion. A confirmation reached under `auto` carries `review`. A
 * confirmation a plugin forced (a rule or a `tool.before` hook answering `ask`) carries `forcedBy`,
 * so the card can name the plugin and its reason. A confirmation whose call asks every time (the
 * gate's `askAlways`) carries `askAlways: true`: the service never turns its answer into a session
 * grant, so a card offers it once only. A forced ask carries `forcedBy` instead, which means the
 * same for its answer.
 */
export const PermissionRequestSchema = Type.Union([
  Type.Object(
    {
      id: Identifier,
      revision: Type.Integer({ minimum: 1 }),
      taskId: Identifier,
      runId: Identifier,
      executionId: Type.String({ maxLength: 256 }),
      toolCallId: Type.String({ maxLength: 256 }),
      kind: Type.Literal('confirmation'),
      scope: GrantScopeSchema,
      title: Type.String({ maxLength: 500 }),
      detail: Type.String({ maxLength: CONFIRM_DETAIL_CHARS }),
      voiceApproval: Type.Optional(VoiceApprovalSchema),
      allowlistEntry: Type.Optional(ShellAllowlistEntrySchema),
      review: Type.Optional(ConfirmReviewSchema),
      forcedBy: Type.Optional(ForcedAskSchema),
      askAlways: Type.Optional(Type.Literal(true)),
      createdAt: Type.String(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      id: Identifier,
      revision: Type.Integer({ minimum: 1 }),
      taskId: Identifier,
      runId: Identifier,
      executionId: Type.String({ maxLength: 256 }),
      toolCallId: Type.String({ maxLength: 256 }),
      kind: Type.Literal('input'),
      title: Type.String({ maxLength: 4000 }),
      options: Type.Array(Type.String({ maxLength: 500 }), { maxItems: 8 }),
      voiceDraft: Type.Optional(VoiceDraftSchema),
      createdAt: Type.String(),
    },
    { additionalProperties: false },
  ),
]);
export type PermissionRequest = Static<typeof PermissionRequestSchema>;

/**
 * The renderer's reply to a request; the runtime rejects a reply whose shape does not fit the kind.
 * `confirmation` takes a decision (a bash confirm's add-to-allowlist choice adds the entry through
 * the desktop settings first, then answers `once`); `input` takes an answer or a skip.
 */
/** Maximum length of a user answer to an `input` request (`PermissionAnswer`). */
export const MAX_ANSWER_CHARS = 10000;

export const PermissionAnswerSchema = Type.Union([
  Type.Object(
    {
      decision: Type.Union([
        Type.Literal('once'),
        Type.Literal('session'),
        Type.Literal('declined'),
      ]),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      answer: Type.String({ minLength: 1, maxLength: MAX_ANSWER_CHARS }),
      reviewedDraft: Type.Optional(Type.Literal(true)),
    },
    {
      additionalProperties: false,
    },
  ),
  Type.Object({ skipped: Type.Literal(true) }, { additionalProperties: false }),
]);
export type PermissionAnswer = Static<typeof PermissionAnswerSchema>;

/**
 * Whether a scope is allowed without a prompt or review under a tier. Reads inside the
 * task folder never prompt: the agent reading its own output is not a decision.
 * A `computer` scope follows the tier only in attended runs: the computer path enforces its hard
 * scope check and the unattended rule (only an approved recipe step of the frozen grant) before it
 * calls the gate, so an unattended computer action never reaches this function. Reading a target
 * the run already selected (`effect: 'read'`) never prompts, as reading the task folder does not.
 * Access scopes are reviewed under `auto`.
 */
export function tierAllows(tier: PermissionTier, scope: GrantScope): boolean {
  if (tier === 'always') return true;
  if ('location' in scope && scope.tool === 'read' && scope.location === 'inside') return true;
  if (scope.tool === 'computer' && scope.effect === 'read') return true;
  if (tier === 'manual') return false;
  // `auto` needs no review for the task's own folder, for web search and fetch, which only
  // read (a search query, a GET per URL), or for the `app` tool, which publishes only the task's
  // own app and calls its backend through the same consent-gated capability proxy.
  return (
    scope.tool === 'web' ||
    scope.tool === 'app' ||
    ('location' in scope && scope.location === 'inside')
  );
}

/**
 * A task's call of a shell capability op (`files.import`, `clipboard.read`…) while the shell serves
 * it: published as `capability.requested` and listed in the task's summary until it ends, so the
 * conversation shows that the task waits for the desktop. Nothing of it is persisted.
 */
export const CapabilityRequestSchema = Type.Object(
  {
    id: Identifier,
    capability: Type.String({ minLength: 1, maxLength: 128 }),
    taskId: Identifier,
    runId: Identifier,
    executionId: Type.String({ maxLength: 256 }),
    createdAt: Type.String(),
    /** When the op's time limit ends the call. */
    expiresAt: Type.String(),
  },
  { additionalProperties: false },
);
export type CapabilityRequest = Static<typeof CapabilityRequestSchema>;
