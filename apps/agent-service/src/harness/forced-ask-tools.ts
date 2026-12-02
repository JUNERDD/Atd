import { WEB_FETCH_TOOL, WEB_SEARCH_TOOL } from '@atd/agent-contracts';
import { mcpProxyNamespace } from '../mcp/proxy-names.js';

/**
 * The tools whose every call reaches a confirm that takes a forced-ask mark (harness/forced-ask.ts,
 * C19): the gate, with the paths that would skip it checking for a mark first (the shell
 * allowlist in shell-policy.ts, reads and searches of the run's own material in file-tool-gate.ts
 * and harness/search-tools.ts), or the MCP approval for an MCP proxy. A policy that asks for a
 * call of any other tool blocks it instead, since nothing there would ask the user: plugin rules
 * now, plugin `tool.before` hooks later.
 */

/** The parent session's: bash, its file and search tools, and web search and fetch. */
export const PARENT_CONFIRMING_TOOLS: ReadonlySet<string> = new Set([
  'bash',
  'read',
  'write',
  'edit',
  'grep',
  'find',
  'ls',
  WEB_SEARCH_TOOL,
  WEB_FETCH_TOOL,
]);

/**
 * A subagent child's: bash and web search and fetch. Its file and search tools stay inside the
 * task's own material and never confirm (subagents/child-tools.ts).
 */
export const CHILD_CONFIRMING_TOOLS: ReadonlySet<string> = new Set([
  'bash',
  WEB_SEARCH_TOOL,
  WEB_FETCH_TOOL,
]);

/** Whether a call of `tool` reaches a confirm, given the session's confirming tools. */
export function reachesConfirm(confirming: ReadonlySet<string>, tool: string): boolean {
  return confirming.has(tool) || mcpProxyNamespace(tool) !== null;
}
