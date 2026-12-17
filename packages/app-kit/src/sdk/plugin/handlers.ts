import type {
  HostViewEventRequest,
  HostViewOutput,
  PluginHookEvent,
  PluginHookPayload,
  PluginHookPolicyEvent,
  PluginHookResult,
  ResourceRef,
  SlotSubject,
} from '@atd/agent-contracts';
import type { PluginContext } from './types.ts';

/*
 * The functions a plugin runtime registers, by kind, with what the service sends each one and
 * what it accepts back. The service validates every answer; one that does not fit fails that
 * call as described per kind, never the runtime.
 */

export type {
  HostViewAction,
  HostViewContext,
  HostViewEvent,
  HostViewEventRequest,
  HostViewItem,
  HostViewOutput,
  HostViewPatchOp,
  HostViewSection,
  HostViewTree,
  PluginHookEvent,
  PluginHookPayload,
  PluginHookPolicyEvent,
  PluginHookResult,
  SlotSubject,
} from '@atd/agent-contracts';

/**
 * A plugin function. It returns a value, or an async iterable whose items stream to a caller that
 * asked for a stream (a generator's return value becomes the result). Inputs and results are JSON
 * plus `Uint8Array`s. Hooks, tools and views are never streamed: they return their answer.
 */
export type PluginHandler<Input = never> = (input: Input, atd: PluginContext) => unknown;

/**
 * A direct command reports via its capabilities (notification, status item or view refresh).
 * In an approved voice task, returning a string or just { text: string } shares up to 100,000
 * characters with the task and a requested next step. Return nothing for an action without
 * text. A throw stops the sequence. Never return credentials or private runtime state.
 */
export interface PluginCommandInput {
  /** The text typed after the command. */
  text: string;
  /** Its argument values. */
  args: Readonly<Record<string, string | number | boolean>>;
  /**
   * The text a selection place handed it (the selection toolbar, text recognized in a
   * screenshot); empty when it ran from anywhere else.
   */
  selection: string;
  /** The session it ran on from that session's menu (`itemMenu:session`); absent elsewhere. */
  subject?: SlotSubject;
}

/** What a trigger's function receives, by the source that started it. */
export type PluginTriggerInput =
  | { on: 'hotkey' }
  | { on: 'schedule'; scheduledFor: string }
  | { on: 'event'; event: string; data: unknown }
  /** Copies of the files the user sent, which only this plugin can read (`resources.read`). */
  | { on: 'fileOpen'; files: ResourceRef[] };

/** One part of a plugin tool's result: text, or an image as base64 `data` (not a `Uint8Array`). */
export type PluginToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

/**
 * A plugin tool's answer: what the model reads as the call's result, at most 64 parts and nothing
 * else. `isError` reports a failure the model reads as one. Any other answer, a throw, or a
 * stream (a generator's items are not forwarded) fails the call with an error that names the
 * plugin.
 */
export interface PluginToolResult {
  content: PluginToolContent[];
  isError?: boolean;
}

/**
 * A tool the agent calls (`best.atd` `tools`). `input` is the call's arguments, already checked
 * against the tool's declared `parameters`. Each call passes the user's approval first, under the
 * task's tier, and the call's `atd.signal` aborts when the run stops.
 */
export type PluginToolHandler<Input = never> = (
  input: Input,
  atd: PluginContext,
) => PluginToolResult | Promise<PluginToolResult>;

/**
 * A host view's handler (`best.atd` `views`): the host sends every event of one open copy
 * (`request.instance` stays the same while it is open) and draws the answer. An answer over the
 * view limits (500 nodes, depth 8, 8 KiB of text per field, 100 patch operations) or outside the
 * schema is refused and the view shows its error with Retry. The call gives up after 30 s, and
 * closing the view aborts it (`atd.signal`).
 */
export type PluginViewHandler = (
  request: HostViewEventRequest,
  atd: PluginContext,
) => HostViewOutput | Promise<HostViewOutput>;

/**
 * What a hook may answer: a policy hook its event's result, or nothing (`undefined` or `null`)
 * for no change; an observe hook's answer is ignored.
 */
export type PluginHookAnswer<E extends PluginHookEvent> = E extends PluginHookPolicyEvent
  ? PluginHookResult<E> | null | undefined
  : void;

/** One event's hook: it receives that event's payload. */
export type PluginHookHandler<E extends PluginHookEvent> = (
  payload: PluginHookPayload<E>,
  atd: PluginContext,
) => PluginHookAnswer<E> | Promise<PluginHookAnswer<E>>;

/**
 * Agent hooks by event (design §5). Each event runs in one mode, with a deadline and default
 * scopes (agent-contracts `PLUGIN_HOOK_EVENT_SPECS`): a subscription in the other mode never runs
 * and its plugin page says so. A policy hook's answer counts only within its deadline, which a
 * runtime that still has to start spends too (the service warms the runtime when a run starts);
 * a throw, a late or an invalid answer takes the event's failure default: `tool.before` blocks the
 * call, every other event changes nothing. Three timeouts in a row pause the plugin's hooks for
 * the session. Observe hooks (`turn.end`, `run.end`, `model.select`) are never waited for.
 * `context.rewrite` runs only in a runtime the user trusted.
 *
 * Gaps to know:
 * - `compact.before` runs for a compaction the user starts, never for automatic compaction.
 * - `run.end` runs even while the plugin's hooks are paused for the session.
 * - After the service restarts, a task's `compact.before` hooks are known only once a run of that
 *   task has run again: a compaction before that runs none.
 */
export type PluginHookHandlers = { [E in PluginHookEvent]?: PluginHookHandler<E> };
