import type { HookMode, HookScope } from '@atd/plugin-kit/model';
import { Type, type Static } from 'typebox';
import { PLUGIN_HOOK_LIMITS } from './plugin-hook-payloads.js';

/**
 * Plugin agent hooks (plugin-system plan T4, design §5): the hook event table, payloads, results,
 * modes, deadlines and tiers, and the effect records the transcript shows (C30). Owned by T4.
 *
 * A plugin subscribes in its manifest (`permissions.hooks`, C2; plugin-kit validates the shape)
 * and its runtime answers the IPC `hook` message (plugin-runtime.ts). The service dispatches only
 * the events below, and only in each event's one mode; any other subscription is never run. Every
 * answer is untrusted: the service validates it against the event's result schema, and an answer
 * that fails, arrives late or never arrives takes the event's failure default (D8): `tool.before`
 * blocks the call, every other event changes nothing. Payloads and results are plain JSON.
 */

/** The hook events this build dispatches, in the design's table order. */
export const PLUGIN_HOOK_EVENTS = [
  'prompt.compose',
  'input.transform',
  'context.inject',
  'context.rewrite',
  'tool.before',
  'tool.after',
  'turn.end',
  'compact.before',
  'run.end',
  'model.select',
] as const;
export type PluginHookEvent = (typeof PLUGIN_HOOK_EVENTS)[number];

/** How the host runs one event's subscriptions. */
export interface PluginHookEventSpec {
  /** The one mode a subscription may declare; a subscription in the other mode never runs. */
  mode: HookMode;
  /**
   * A policy hook's deadline in ms, counted from the request (a runtime that still has to start
   * spends it too); null for observe hooks, which the run never waits for.
   */
  deadlineMs: number | null;
  /** What turning the plugin on authorizes (plugin-permission-groups.ts). */
  tier: 'grant' | 'sensitive';
  /** Only a runtime the user trusted runs it (`context.rewrite`); a sandboxed one is skipped. */
  trustedOnly: boolean;
  /**
   * Where it applies when the declaration names no `scopes` (D17). `codemode` matters only for
   * tool events: the calls a codemode script makes.
   */
  defaultScopes: readonly HookScope[];
}

const EVERYWHERE: readonly HookScope[] = ['parent', 'subagent', 'codemode'];
const PARENT: readonly HookScope[] = ['parent'];
const policy = (deadlineMs: number, tier: 'grant' | 'sensitive', defaultScopes = EVERYWHERE) => ({
  mode: 'policy' as const,
  deadlineMs,
  tier,
  trustedOnly: false,
  defaultScopes,
});
const observe = { mode: 'observe', deadlineMs: null, tier: 'grant', trustedOnly: false } as const;

export const PLUGIN_HOOK_EVENT_SPECS: Readonly<Record<PluginHookEvent, PluginHookEventSpec>> = {
  'prompt.compose': policy(1500, 'grant', PARENT),
  'input.transform': policy(1000, 'sensitive'),
  'context.inject': policy(1500, 'sensitive', PARENT),
  'context.rewrite': { ...policy(2000, 'sensitive'), trustedOnly: true },
  'tool.before': policy(2000, 'sensitive'),
  'tool.after': policy(2000, 'sensitive'),
  'turn.end': { ...observe, defaultScopes: EVERYWHERE },
  'compact.before': policy(3000, 'sensitive'),
  'run.end': { ...observe, defaultScopes: PARENT },
  'model.select': { ...observe, defaultScopes: EVERYWHERE },
};

/** No policy hook waits longer, whatever later versions let a declaration ask for. */
export const PLUGIN_HOOK_MAX_DEADLINE_MS = 5000;
/** An observe hook still running after this long is cancelled; the run never waited for it. */
export const PLUGIN_HOOK_OBSERVE_LIMIT_MS = 10_000;
/** Consecutive timeouts of one plugin's hooks in a session that pause them for the session. */
export const PLUGIN_HOOK_PAUSE_AFTER_TIMEOUTS = 3;

export function isPluginHookEvent(event: string): event is PluginHookEvent {
  return Object.hasOwn(PLUGIN_HOOK_EVENT_SPECS, event);
}

export * from './plugin-hook-payloads.js';

const closed = { additionalProperties: false } as const;
const ReasonSchema = Type.String({ maxLength: PLUGIN_HOOK_LIMITS.reason });

/**
 * What a plugin did that the person should see (C30): it blocked or asked about a call, rewrote a
 * call's input or result, changed what the model sees this run, changed or answered the user's
 * message, or had its hooks paused for the session after repeated timeouts. `prompt.compose`
 * sections and observe hooks write none (the plugin page lists them).
 */
export const PluginEffectSchema = Type.Union([
  Type.Literal('blocked'),
  Type.Literal('asked'),
  Type.Literal('changedInput'),
  Type.Literal('changedResult'),
  Type.Literal('addedContext'),
  Type.Literal('changedMessage'),
  Type.Literal('paused'),
]);
export type PluginEffect = Static<typeof PluginEffectSchema>;

/** Custom type of the session entry each effect writes; session files keep it, so it never changes. */
export const PLUGIN_EFFECT_ENTRY = 'app-plugin-effect';

const effectFields = {
  effect: PluginEffectSchema,
  pluginId: Type.String({ minLength: 1, maxLength: 128 }),
  /** The plugin's name as the run froze it; user data, never translated. */
  pluginName: Type.String({ minLength: 1, maxLength: 256 }),
  /** The plugin's own text (a rule's or hook's reason, a note, a reply); absent without one. */
  reason: Type.Optional(ReasonSchema),
};

/**
 * One `app-plugin-effect` entry. `toolCallId` names the transcript's tool call it belongs to (a
 * codemode script's nested call names the script's call); without one it stands alone where it
 * was written. Plugin rules (T2) write the same records for their block and ask.
 */
export const PluginEffectRecordSchema = Type.Object(
  { ...effectFields, toolCallId: Type.Optional(Type.String()), at: Type.Number() },
  closed,
);
export type PluginEffectRecord = Static<typeof PluginEffectRecordSchema>;

/** An effect as a tool block lists it (`ServiceBlock` `pluginEffects`). */
export const ToolPluginEffectSchema = Type.Object(effectFields, closed);
export type ToolPluginEffect = Static<typeof ToolPluginEffectSchema>;

/** The `decision` of a run audit line a plugin hook wrote. */
export const PLUGIN_HOOK_DECISION = 'plugin-hook';

/**
 * One run audit line of a hook that had an effect or failed. The audit writer adds its `ts`.
 * `failure` is the runtime's or the service's code (`timeout`, `bad_response`, ...) when the hook
 * did not answer usably and its event's failure default applied; `enforcedAs: 'block'` marks an
 * `ask` on a tool that never reaches a confirm, which was blocked instead (C19).
 */
export const PluginHookAuditSchema = Type.Object({
  decision: Type.Literal(PLUGIN_HOOK_DECISION),
  taskId: Type.String(),
  runId: Type.String(),
  executionId: Type.String(),
  pluginId: Type.String(),
  event: Type.String(),
  effect: Type.Optional(PluginEffectSchema),
  toolCallId: Type.Optional(Type.String()),
  parentToolCallId: Type.Optional(Type.String()),
  tool: Type.Optional(Type.String()),
  reason: Type.Optional(Type.String()),
  failure: Type.Optional(Type.String()),
  enforcedAs: Type.Optional(Type.Literal('block')),
});
export type PluginHookAudit = Static<typeof PluginHookAuditSchema>;
