import type { ForcedAsk } from '@atd/agent-contracts';

/**
 * Forced asks (design §5, C15): a plugin's demand that the user confirms one tool call. A policy
 * layer that sees the call before it runs (plugin rules in plugins/rules-policy.ts, plugin
 * `tool.before` hooks later) marks the call; the call's own approval gate (harness/gate.ts), or
 * for an MCP proxy the MCP approval (mcp/proxy-tool.ts), takes the mark and asks once, after the
 * task's session grants and before its tier. Only calls of tools that always reach such a confirm
 * are marked (harness/forced-ask-tools.ts); a path that would skip its confirm checks for a mark
 * first (`hasForcedAsk`). The marking layer drops a mark left when the call ended, a call that
 * failed before its confirm.
 *
 * Marks are keyed by task, execution (the parent run's or one child's) and tool call id, since a
 * provider's call ids need not be unique beyond one model's turns. Pi loads the child bridge
 * through its own loader, so a child's policy handler and the gate it calls run in different
 * module instances: the marks live on `globalThis` under a versioned symbol, as the subagent
 * registry does (subagents/registry.ts).
 */

/** One tool call as both the marking layer and the gate know it. */
export interface ForcedAskCall {
  taskId: string;
  executionId: string;
  toolCallId: string;
}

/**
 * Marks kept at most; the oldest goes first. A call that a later `tool_call` handler blocks after
 * it was marked reaches neither its gate nor its result, so this bounds what such calls leave.
 */
const MAX_MARKS = 512;

const STORE_KEY = Symbol.for('ai.agent-service.forced-asks.v1');

function marks(): Map<string, ForcedAsk> {
  const global = globalThis as Record<symbol, Map<string, ForcedAsk> | undefined>;
  const existing = global[STORE_KEY];
  if (existing) return existing;
  const created = new Map<string, ForcedAsk>();
  global[STORE_KEY] = created;
  return created;
}

function keyOf(call: ForcedAskCall): string {
  return `${call.taskId}\0${call.executionId}\0${call.toolCallId}`;
}

/**
 * Marks `call` for one confirm. A call already marked keeps its first mark: policy decisions run in
 * a fixed order, and the first that asks is the one the confirm names.
 */
export function forceAsk(call: ForcedAskCall, ask: ForcedAsk): void {
  const store = marks();
  const key = keyOf(call);
  if (store.has(key)) return;
  store.set(key, ask);
  for (const oldest of store.keys()) {
    if (store.size <= MAX_MARKS) break;
    store.delete(oldest);
  }
}

/**
 * Whether `call` is marked, leaving the mark for the gate: a path that would let the call run
 * without a confirm (the shell allowlist, reads of the run's own material) goes to the gate instead.
 */
export function hasForcedAsk(call: ForcedAskCall): boolean {
  return marks().has(keyOf(call));
}

/** Takes the mark of `call`, or null when it has none; a mark is taken once. */
export function takeForcedAsk(call: ForcedAskCall): ForcedAsk | null {
  const store = marks();
  const key = keyOf(call);
  const ask = store.get(key);
  if (ask === undefined) return null;
  store.delete(key);
  return ask;
}
