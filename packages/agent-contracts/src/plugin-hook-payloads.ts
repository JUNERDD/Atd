import { Type, type Static } from 'typebox';
import { PermissionTierSchema } from './confirms.js';
import type { PluginHookEvent } from './plugin-hooks.js';
import { RunStatusSchema } from './task.js';

/**
 * What crosses the plugin hook boundary (plan T4, design §5): the payload each event's hook
 * receives and the answer a policy hook may give, with their size caps. plugin-hooks.ts owns the
 * event table and re-exports these.
 */

/** Size caps, in characters, of what crosses the hook boundary. */
export const PLUGIN_HOOK_LIMITS = {
  /** `prompt.compose`'s section. */
  section: 8192,
  /** All of `context.inject`'s messages together. */
  injected: 16_384,
  /** One message's text in the `context.rewrite` payload, and a replacement text. */
  message: 16_384,
  /** Messages in the `context.rewrite` payload; older ones are left out. */
  messages: 200,
  /** Tool result text in the `tool.after` payload and a replacement content. */
  content: 65_536,
  /** The user's text in `input.transform` and a replacement. */
  input: 65_536,
  /** A reason, note or reply the plugin writes for the person; the effect line shows it. */
  reason: 500,
  /** `compact.before`'s instructions. */
  instructions: 2000,
} as const;

const closed = { additionalProperties: false } as const;
const ReasonSchema = Type.String({ maxLength: PLUGIN_HOOK_LIMITS.reason });

/** What started the run a hook runs in. */
export const PluginHookRunKindSchema = Type.Union([
  Type.Literal('task'),
  Type.Literal('command'),
  Type.Literal('automation'),
  Type.Literal('subagent'),
]);
export type PluginHookRunKind = Static<typeof PluginHookRunKindSchema>;

/** The run every payload names. */
export const PluginHookRunSchema = Type.Object(
  {
    taskId: Type.String(),
    runId: Type.String(),
    kind: PluginHookRunKindSchema,
    /** `provider/model`, empty when no model is selected. */
    model: Type.String(),
    tier: PermissionTierSchema,
    /** The app's language (`en`, `zh-CN`). */
    language: Type.String(),
  },
  closed,
);
export type PluginHookRun = Static<typeof PluginHookRunSchema>;

const run = { run: PluginHookRunSchema };
const TokenUsageSchema = Type.Object(
  {
    input: Type.Integer({ minimum: 0 }),
    output: Type.Integer({ minimum: 0 }),
    cacheRead: Type.Integer({ minimum: 0 }),
    cacheWrite: Type.Integer({ minimum: 0 }),
  },
  closed,
);

/**
 * One message of `context.rewrite`'s payload, by its position in the request. `system` stands for
 * every message the host owns (system prompt updates and the like); an answer must keep those.
 */
export const PluginHookMessageSchema = Type.Object(
  {
    index: Type.Integer({ minimum: 0 }),
    role: Type.Union([
      Type.Literal('user'),
      Type.Literal('assistant'),
      Type.Literal('toolResult'),
      Type.Literal('system'),
    ]),
    /** Its text parts, cut to `PLUGIN_HOOK_LIMITS.message`; images are left out. */
    text: Type.String(),
    /** The calls an assistant message makes, which their results must keep following. */
    toolCalls: Type.Optional(Type.Array(Type.String())),
  },
  closed,
);

/** What each event's hook receives. */
export const PluginHookPayloadSchemas = {
  'prompt.compose': Type.Object(run, closed),
  'input.transform': Type.Object(
    {
      ...run,
      text: Type.String(),
      images: Type.Array(Type.Object({ mimeType: Type.String() }, closed)),
    },
    closed,
  ),
  /** `message` is the run's prompt text, cut to `PLUGIN_HOOK_LIMITS.injected`. */
  'context.inject': Type.Object({ ...run, message: Type.String() }, closed),
  'context.rewrite': Type.Object(
    { ...run, messages: Type.Array(PluginHookMessageSchema), truncated: Type.Boolean() },
    closed,
  ),
  'tool.before': Type.Object(
    {
      ...run,
      tool: Type.String(),
      toolCallId: Type.String(),
      input: Type.Record(Type.String(), Type.Unknown()),
      scope: Type.Union([
        Type.Literal('parent'),
        Type.Literal('subagent'),
        Type.Literal('codemode'),
      ]),
      parentToolCallId: Type.Optional(Type.String()),
    },
    closed,
  ),
  'tool.after': Type.Object(
    {
      ...run,
      tool: Type.String(),
      toolCallId: Type.String(),
      input: Type.Record(Type.String(), Type.Unknown()),
      /** The result's text, cut to `PLUGIN_HOOK_LIMITS.content`. */
      content: Type.String(),
      truncated: Type.Boolean(),
      isError: Type.Boolean(),
    },
    closed,
  ),
  'turn.end': Type.Object(
    {
      ...run,
      usage: Type.Union([TokenUsageSchema, Type.Null()]),
      toolCalls: Type.Integer({ minimum: 0 }),
    },
    closed,
  ),
  'compact.before': Type.Object(
    {
      ...run,
      messages: Type.Integer({ minimum: 0 }),
      tokens: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
    },
    closed,
  ),
  'run.end': Type.Object(
    {
      ...run,
      status: RunStatusSchema,
      durationMs: Type.Integer({ minimum: 0 }),
      usage: TokenUsageSchema,
    },
    closed,
  ),
  'model.select': Type.Object(
    { ...run, model: Type.String(), previous: Type.Union([Type.String(), Type.Null()]) },
    closed,
  ),
} satisfies Record<PluginHookEvent, unknown>;

export type PluginHookPayload<E extends PluginHookEvent> = Static<
  (typeof PluginHookPayloadSchemas)[E]
>;

/**
 * What a policy hook may answer; `null` (the SDK's answer for `undefined`) always means "no
 * change". Observe hooks' answers are ignored. A `context.rewrite` answer lists the request's
 * messages to keep, in order, by index, optionally with a user message's new text, and new user
 * messages to add; it must keep the last message and every result of a kept tool call.
 */
export const PluginHookResultSchemas = {
  'prompt.compose': Type.Object(
    { section: Type.String({ maxLength: PLUGIN_HOOK_LIMITS.section }) },
    closed,
  ),
  'input.transform': Type.Union([
    Type.Object({ text: Type.String({ maxLength: PLUGIN_HOOK_LIMITS.input }) }, closed),
    Type.Object({ handled: Type.Literal(true), reply: ReasonSchema }, closed),
  ]),
  'context.inject': Type.Object(
    {
      messages: Type.Array(
        Type.Object({
          text: Type.String({ minLength: 1, maxLength: PLUGIN_HOOK_LIMITS.injected }),
        }),
        { maxItems: 8 },
      ),
    },
    closed,
  ),
  'context.rewrite': Type.Object(
    {
      messages: Type.Array(
        Type.Union([
          Type.Object(
            {
              keep: Type.Integer({ minimum: 0 }),
              text: Type.Optional(Type.String({ maxLength: PLUGIN_HOOK_LIMITS.message })),
            },
            closed,
          ),
          Type.Object({ text: Type.String({ maxLength: PLUGIN_HOOK_LIMITS.message }) }, closed),
        ]),
        { minItems: 1, maxItems: PLUGIN_HOOK_LIMITS.messages + 8 },
      ),
    },
    closed,
  ),
  'tool.before': Type.Object(
    {
      decision: Type.Union([Type.Literal('block'), Type.Literal('ask'), Type.Literal('allow')]),
      reason: Type.Optional(ReasonSchema),
      /** The call's new input, checked against the tool's own schema before it is used. */
      input: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    },
    closed,
  ),
  'tool.after': Type.Object(
    {
      content: Type.Optional(Type.String({ maxLength: PLUGIN_HOOK_LIMITS.content })),
      isError: Type.Optional(Type.Boolean()),
      /** Shown on the effect line beside the call. */
      note: Type.Optional(ReasonSchema),
    },
    closed,
  ),
  'compact.before': Type.Object(
    { instructions: Type.String({ maxLength: PLUGIN_HOOK_LIMITS.instructions }) },
    closed,
  ),
} as const;

export type PluginHookPolicyEvent = keyof typeof PluginHookResultSchemas;
export type PluginHookResult<E extends PluginHookPolicyEvent> = Static<
  (typeof PluginHookResultSchemas)[E]
>;
