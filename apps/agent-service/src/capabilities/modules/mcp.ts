import { randomUUID } from 'node:crypto';
import {
  errorMessage,
  isLegacyAppId,
  type AppMcpTool,
  type CapabilityConsumer,
  type McpCallToolInput,
  type McpCallToolOutput,
  type McpListToolsInput,
  type McpServerConfig,
} from '@atd/agent-contracts';
import { McpApprovalBroker } from '../../mcp/approval.js';
import type { McpAuthority } from '../../mcp/authority.js';
import { McpError } from '../../mcp/errors.js';
import { CapabilityFailure, capabilityDenied } from '../errors.js';
import type { ModuleHost } from '../registry.js';

/**
 * `mcp.listTools` and `mcp.callTool` through the MCP authority's facade, the path runner proxies
 * and the MCP routes use: launch approvals, the server's include/exclude lists, argument
 * validation and its configuration revision all apply. Each caller passes the servers it may
 * reach and decides what a tool the server's policy guards (`approveTools`) needs: apps are
 * refused such tools (apps/capabilities/broker.ts), plugins need a consent for the tool.
 */

/** The record of `serverId` among `records` when it is enabled. */
export function enabledServer(records: McpServerConfig[], serverId: string): McpServerConfig {
  const record = records.find((item) => item.serverId === serverId);
  if (!record || record.disabled)
    throw new CapabilityFailure('not_found', `No enabled MCP server ${serverId}.`);
  return record;
}

/** Whether the server's policy asks before `tool` runs. */
export function isGuarded(record: McpServerConfig, tool: string): boolean {
  return McpApprovalBroker.approvalRequired(record.approveTools, tool);
}

/**
 * A failure from the MCP layer as the caller reads it. A server that is not approved to launch, or
 * whose launch changed since, is the user's to approve in Settings (`approve-server`).
 */
export function mcpFailure(error: unknown): CapabilityFailure {
  if (!(error instanceof McpError))
    return new CapabilityFailure('upstream_failed', errorMessage(error));
  if (error.code === 'forbidden') return capabilityDenied(error.message);
  if (error.code === 'approval_required' || error.code === 'approval_changed')
    return new CapabilityFailure(error.code, error.message, 'approve-server');
  return new CapabilityFailure(error.code, error.message);
}

/** The tools of `input.serverId`, or of every enabled server among `records`. */
export async function mcpListTools(
  authority: McpAuthority,
  records: McpServerConfig[],
  input: McpListToolsInput,
  signal: AbortSignal,
): Promise<{ tools: AppMcpTool[] }> {
  const servers = input.serverId
    ? [enabledServer(records, input.serverId)]
    : records.filter((record) => !record.disabled);
  const tools: AppMcpTool[] = [];
  for (const record of servers) {
    try {
      for (const tool of await authority.facade.listTools(record.serverId, signal))
        tools.push({
          serverId: tool.serverId,
          name: tool.name,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
        });
    } catch (error) {
      signal.throwIfAborted();
      // One server's failure (not approved, signed out, down) leaves the others listed.
      if (input.serverId) throw mcpFailure(error);
    }
  }
  return { tools: tools.slice(0, 1000) };
}

export interface McpCallTarget {
  /** The enabled server whose policy the caller checked; the call is pinned to its revision. */
  record: McpServerConfig;
  /** Names the caller in the MCP audit (`app:<id>`, `plugin:<id>`). */
  executionId: string;
  /** The caller already approved a guarded tool, so the facade asks nobody. */
  approved: boolean;
}

export async function mcpCallTool(
  authority: McpAuthority,
  target: McpCallTarget,
  input: McpCallToolInput,
  signal: AbortSignal,
): Promise<McpCallToolOutput> {
  try {
    const result = await authority.facade.callTool(
      {
        operationId: randomUUID(),
        // No task: no per-task connection alias, no task folder for artifacts.
        taskId: '',
        runId: '',
        executionId: target.executionId,
        // Pinned to the revision whose policy the caller checked: a changed server fails with
        // `conflict` instead of running under a policy nobody checked.
        configRevision: target.record.revision,
        ...(target.approved ? { preapprove: async () => ({ allowed: true as const }) } : {}),
      },
      input.serverId,
      input.name,
      input.arguments,
      signal,
    );
    return {
      content: result.content,
      ...(result.structuredContent !== undefined
        ? { structuredContent: result.structuredContent }
        : {}),
      isError: result.isError,
    };
  } catch (error) {
    signal.throwIfAborted();
    throw mcpFailure(error);
  }
}

function executionIdOf(consumer: CapabilityConsumer): string {
  return 'pluginId' in consumer ? `plugin:${consumer.pluginId}` : consumer.kind;
}

/**
 * The app a user app that became a plugin is (an app id, which only an agent source may publish
 * under), or undefined for any other caller.
 */
function appOf(consumer: CapabilityConsumer): string | undefined {
  return 'pluginId' in consumer && isLegacyAppId(consumer.pluginId) ? consumer.pluginId : undefined;
}

/**
 * A user app's call as apps make it (apps/capabilities/broker.ts), whoever runs its backend: the
 * user's servers only, and no tool the server's policy guards, which needs a confirm an app call
 * has no place to show.
 */
function appCallTool(
  authority: McpAuthority,
  appId: string,
  input: McpCallToolInput,
  signal: AbortSignal,
): Promise<McpCallToolOutput> {
  const record = enabledServer(authority.configured(), input.serverId);
  if (isGuarded(record, input.name))
    throw capabilityDenied(
      `MCP server ${input.serverId} asks for approval before ${input.name} runs, which an app call cannot ask for. Use agent.run for it.`,
    );
  return mcpCallTool(
    authority,
    { record, executionId: `app:${appId}`, approved: false },
    input,
    signal,
  );
}

/**
 * The `mcp` module for plugins: every enabled server, the user's and the plugin layer's. A tool
 * the server's policy guards needs the plugin's consent for that tool (subject `<server>/<tool>`)
 * on top of the module's; the broker asks for it before the call runs, and the call then runs on
 * the server revision that decision saw. A user app that became a plugin keeps the apps' policy
 * (`appCallTool`): it lists and calls the user's servers only.
 */
export function mcpModule(mcp: () => Promise<McpAuthority>): ModuleHost<'mcp'> {
  const decided = new WeakMap<McpCallToolInput, McpServerConfig>();
  return {
    ops: {
      'mcp.listTools': {
        run: async (input, { signal, consumer }) => {
          const authority = await mcp();
          const servers =
            appOf(consumer) === undefined ? authority.allServers() : authority.configured();
          return mcpListTools(authority, servers, input, signal);
        },
      },
      'mcp.callTool': {
        // An app never runs a guarded tool (`appCallTool`), so it is never asked to allow one.
        consentSubject: async (input, _signal, consumer) => {
          if (appOf(consumer) !== undefined) return undefined;
          const record = enabledServer((await mcp()).allServers(), input.serverId);
          decided.set(input, record);
          if (!isGuarded(record, input.name)) return undefined;
          return {
            key: `${input.serverId}/${input.name}`,
            label: `${input.name} on ${input.serverId}`.slice(0, 256),
          };
        },
        run: async (input, { signal, consumer }) => {
          const appId = appOf(consumer);
          if (appId !== undefined) return appCallTool(await mcp(), appId, input, signal);
          const record = decided.get(input);
          // Authorization resolves the server first; a call it did not see is not run.
          if (!record) throw capabilityDenied(`mcp.callTool ${input.name} was not authorized.`);
          const target = {
            record,
            executionId: executionIdOf(consumer),
            approved: isGuarded(record, input.name),
          };
          return mcpCallTool(await mcp(), target, input, signal);
        },
      },
    },
  };
}
