import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionFactory,
} from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { Compile } from 'typebox/compile';
import { errorMessage, type GrantScope, type PluginToolDetails } from '@atd/agent-contracts';
import type { Gate } from '../../harness/gate.js';
import { normalizeInputSchema } from '../../mcp/policy.js';
import { UNATTENDED_DECLINED } from '../../unattended.js';
import type { PluginRuntimes, RuntimeLease } from '../runtime/index.js';
import type { FrozenPluginTool } from './frozen.js';

/**
 * The session proxies of a run's plugin tools (design §5): each one is registered under its
 * model-visible name with the manifest's description and input schema, and each call passes the
 * session's approval gate before the plugin's runtime runs it at the revision the run froze. The
 * runtime answers with tool content (`{ content: [{ type: 'text', text }], isError? }`, text and
 * images); anything else fails the call. A call the user declines, or an unattended run's call
 * nobody can confirm, never reaches the runtime.
 *
 * A call that fails here (declined, not run, or answered with something else) is answered as a
 * failed result rather than a thrown error, with the model-visible text a throw would give: pi
 * replaces a thrown error's details with `{}`, and the block names the plugin from them
 * (transcript-details, C35). Aborts, and a confirm that expired or was cancelled, still throw, so
 * pi's abort handling is untouched. The transcript tells a decline from a failure by the gate's
 * `app-permission` record, never by how the call ended.
 */

/** What a session's plugin tools run on. */
export interface PluginToolHost {
  /** The session's gate: the parent's, or one child execution's (subagents/approvals.ts). */
  gate: Gate;
  runtimes: PluginRuntimes;
}

const PluginToolResultSchema = Type.Object(
  {
    content: Type.Array(
      Type.Union([
        Type.Object(
          { type: Type.Literal('text'), text: Type.String() },
          { additionalProperties: false },
        ),
        Type.Object(
          { type: Type.Literal('image'), data: Type.String(), mimeType: Type.String() },
          { additionalProperties: false },
        ),
      ]),
      { maxItems: 64 },
    ),
    isError: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
const PluginToolResult = Compile(PluginToolResultSchema);

/** The gate's own text for a declined call, passed so a decline can be told from other failures. */
const DECLINED = 'The user declined this action.';

/** What the confirm of a call names, and what its session grant covers: the whole plugin. */
function pluginScope(tool: FrozenPluginTool): GrantScope {
  return { tool: 'plugin', pluginId: tool.pluginId, pluginName: tool.pluginName };
}

/** The tool block's details: the plugin, the tool and the renderer that may draw the call. */
export function pluginToolDetails(tool: FrozenPluginTool): PluginToolDetails {
  return {
    type: 'plugin',
    pluginId: tool.pluginId,
    pluginName: tool.pluginName,
    tool: tool.localName,
    ...(tool.title ? { title: tool.title.slice(0, 256) } : {}),
    ...(tool.renderer ? { renderer: tool.renderer } : {}),
    revision: tool.revision,
  };
}

type ProxyResult = AgentToolResult<PluginToolDetails>;

/** A failed call as the model reads it, `message` being what a thrown error would have said. */
function failedResult(tool: FrozenPluginTool, message: string): ProxyResult {
  return {
    content: [{ type: 'text', text: message }],
    details: pluginToolDetails(tool),
    isError: true,
  };
}

/** The runtime's answer as the call's result, or the call's failure when it is not a tool result. */
function toolResult(tool: FrozenPluginTool, value: unknown): ProxyResult {
  if (!PluginToolResult.Check(value))
    return failedResult(
      tool,
      `Plugin "${tool.pluginName}" answered ${tool.localName} with something that is not a tool result.`,
    );
  const content: (TextContent | ImageContent)[] = value.content.map((part) => ({ ...part }));
  return {
    content,
    details: pluginToolDetails(tool),
    ...(value.isError ? { isError: true } : {}),
  };
}

/**
 * Whether the gate's error is its decline (the user's, or an unattended run's): a confirm the run
 * stopped, one that expired, or a failed write is not, and keeps propagating as it is.
 */
function isDecline(error: unknown, signal: AbortSignal | undefined): error is Error {
  if (signal?.aborted || !(error instanceof Error) || error.name === 'AbortError') return false;
  return error.message === DECLINED || error.message === UNATTENDED_DECLINED;
}

/** Registers one session's plugin tools. */
export function registerPluginTools(
  pi: Pick<ExtensionAPI, 'registerTool'>,
  tools: readonly FrozenPluginTool[],
  host: PluginToolHost,
): void {
  for (const tool of tools) {
    pi.registerTool({
      name: tool.proxyName,
      label: tool.title ?? `${tool.pluginName} ${tool.localName}`,
      description: tool.description,
      parameters: Type.Unsafe<Record<string, unknown>>(normalizeInputSchema(tool.parameters)),
      async execute(toolCallId, args, signal) {
        signal?.throwIfAborted();
        try {
          await host.gate({
            toolCallId,
            scope: pluginScope(tool),
            title: `Plugin ${tool.pluginName}: ${tool.title ?? tool.localName}`,
            detail: JSON.stringify({ tool: tool.localName, input: args ?? {} }),
            declinedMessage: DECLINED,
            signal,
          });
        } catch (error) {
          if (isDecline(error, signal)) return failedResult(tool, error.message);
          throw error;
        }
        let lease: RuntimeLease | undefined;
        let value: unknown;
        try {
          lease = await host.runtimes.acquire({ pluginId: tool.pluginId, revision: tool.revision });
          const target = { kind: 'tool', name: tool.localName } as const;
          value = await lease.call(target, args ?? {}, signal ? { signal } : {});
        } catch (error) {
          signal?.throwIfAborted();
          const message = `Plugin "${tool.pluginName}" could not run ${tool.localName}: ${errorMessage(error)}`;
          // An abort that did not come through the signal still throws, as it always did.
          if (error instanceof Error && error.name === 'AbortError') throw new Error(message);
          return failedResult(tool, message);
        } finally {
          lease?.release();
        }
        return toolResult(tool, value);
      },
    });
  }
}

/** The parent session's plugin tools; a restricted computer run's binding has none. */
export function pluginToolsExtension(
  tools: readonly FrozenPluginTool[],
  host: PluginToolHost,
): ExtensionFactory {
  return (pi) => registerPluginTools(pi, tools, host);
}
