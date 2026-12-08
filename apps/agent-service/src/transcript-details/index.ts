import type { ToolResultMessage } from '@earendil-works/pi-ai';
import { Compile } from 'typebox/compile';
import {
  CODEMODE_TOOL,
  COMPUTER_TOOL,
  CONFIGURE_MCP_TOOL,
  ProductArtifactSchema,
  TODO_TOOL,
  ToolBlockDetailsSchema,
  WEB_FETCH_TOOL,
  WEB_SEARCH_TOOL,
  type ProductArtifact,
  type ServiceToolStatus,
  type SubagentAgentEntry,
  type SubagentChildEntry,
  type ToolBlockDetails,
} from '@atd/agent-contracts';
import type { Logger } from '../logging.js';
import { APP_TOOL } from '../apps/tool-name.js';
import { isSubagentLaunch, SUBAGENT_TOOL } from '../subagents/tool-contract.js';
import { projectAppDetails } from './app.js';
import { projectArtifact } from './artifact.js';
import { projectCodemodeDetails, type CodemodeDetailsInput, type StepList } from './codemode.js';
import { projectComputerDetails } from './computer.js';
import { projectEditDetails } from './edit.js';
import { projectMcpApprovalDetails } from './mcp-approval.js';
import { projectMcpAuthRequiredDetails } from './mcp-auth.js';
import { mcpProxyNamespace } from '../mcp/proxy-names.js';
import {
  isPluginToolName,
  projectPluginToolDetails,
  projectRenderedMcpDetails,
} from '../plugins/tools/details.js';
import { projectSubagentDetails, subagentRows, type SubagentRow } from './subagent.js';
import { isSubagentDefine, projectSubagentDefineDetails } from './subagent-define.js';
import { projectTodoDetails } from './todo.js';
import { projectWebFetchDetails, projectWebSearchDetails } from './web.js';

type Projector = (raw: unknown) => ToolBlockDetails | undefined;

/** Compiled once: live projection checks every detailed row on each reprojection. */
const ToolBlockDetailsValidator = Compile(ToolBlockDetailsSchema);
const ProductArtifactValidator = Compile(ProductArtifactSchema);

/**
 * Per-tool projectors from a result's raw `details` (Pi `ToolResultMessage.details`, untrusted
 * JSON) to the whitelisted `ServiceBlock` details. Tools missing here never carry details, except
 * plugin tools and MCP proxies (`projectorOf`) and `subagent` and `codemode` calls, whose rows
 * need more than the result (`projectBlockDetails`).
 */
const PROJECTORS: ReadonlyMap<string, Projector> = new Map<string, Projector>([
  [TODO_TOOL, projectTodoDetails],
  ['edit', projectEditDetails],
  [WEB_SEARCH_TOOL, projectWebSearchDetails],
  [WEB_FETCH_TOOL, projectWebFetchDetails],
  [CONFIGURE_MCP_TOOL, projectMcpApprovalDetails],
  [APP_TOOL, projectAppDetails],
  [COMPUTER_TOOL, projectComputerDetails],
]);

/**
 * Details for one successfully completed tool call; the caller passes only non-error results,
 * except a plugin tool's, whose details only name its plugin (`projectBlockDetails`).
 * The projected object is checked against the contract before it leaves the service, so a
 * projector bug drops the details (the row falls back to the output text) instead of
 * publishing a block the desktop would reject.
 */
export function projectToolDetails(
  tool: string,
  raw: unknown,
  log?: Pick<Logger, 'debug'>,
): ToolBlockDetails | undefined {
  const project = projectorOf(tool);
  if (!project || raw === undefined) return undefined;
  const details = project(raw);
  return details ? checked(tool, details, log) : undefined;
}

/**
 * A tool's projector: its own, a plugin tool's, or for an MCP proxy the plugin details of a tool
 * a `toolRenderer` surface draws (mcp/proxy-tool.ts); other MCP calls carry none.
 */
function projectorOf(tool: string): Projector | undefined {
  const own = PROJECTORS.get(tool);
  if (own) return own;
  if (isPluginToolName(tool)) return projectPluginToolDetails;
  return mcpProxyNamespace(tool) === null
    ? undefined
    : (raw) => projectMcpAuthRequiredDetails(raw) ?? projectRenderedMcpDetails(raw);
}

/** One tool call of an assistant message, as its block reports it (transcript-blocks.ts). */
export interface DetailsCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: ServiceToolStatus;
  result: ToolResultMessage | undefined;
}

/**
 * What a block's details come from besides its own call: the branch's app records by call id
 * (transcript-blocks.ts `BlockLookups`) and the live state of calls still running
 * (live-transcript.ts).
 */
export interface DetailsSources {
  lookups: {
    /** `app-child` entries by the launching `subagent` call id, in `seq` order. */
    children: ReadonlyMap<string, readonly SubagentChildEntry[]>;
    /** `app-agent` entries by the defining `subagent` call id, in entry order. */
    agents: ReadonlyMap<string, readonly SubagentAgentEntry[]>;
    /** Recorded permission outcomes by tool call id. */
    permissions: CodemodeDetailsInput['permissions'];
  };
  /** Latest streamed result rows of running `subagent` calls, by call id. */
  subagentProgress: ReadonlyMap<string, readonly SubagentRow[]>;
  /** Steps of running `codemode` calls, by call id. */
  codemodeProgress: ReadonlyMap<string, StepList>;
  log?: Pick<Logger, 'debug'> | undefined;
}

/**
 * Raw result details stop here: a tool gets the whitelisted projection once completed, with four
 * exceptions. A launching `subagent` call carries its child cards in every status, because they
 * track children the call started (subagent.ts). A `codemode` call does too: its nested calls show
 * as rows while the script runs, and a failed script keeps the calls it made before it failed
 * (codemode.ts). A `subagent` define call shows the definitions its `app-agent` entries recorded
 * once it completed (subagent-define.ts); one that recorded none has none. A plugin tool call
 * names its plugin whatever its outcome (C35): its proxy answers a declined, failed or refused
 * call with the same details (plugins/tools/proxy.ts). A call blocked before it ran (a rule or a
 * `tool.before` hook), or one without a result, has none: nothing on the branch names its plugin.
 */
export function projectBlockDetails(
  call: DetailsCall,
  sources: DetailsSources,
): ToolBlockDetails | undefined {
  const { id, name, args, status, result } = call;
  const { lookups, log } = sources;
  if (name === SUBAGENT_TOOL && isSubagentLaunch(args)) {
    const rows = result ? subagentRows(result.details) : (sources.subagentProgress.get(id) ?? []);
    const children = lookups.children.get(id) ?? [];
    return checked(name, projectSubagentDetails({ args, status, children, rows }), log);
  }
  if (name === SUBAGENT_TOOL && isSubagentDefine(args)) {
    const entries = status === 'completed' ? (lookups.agents.get(id) ?? []) : [];
    return entries.length ? checked(name, projectSubagentDefineDetails(entries), log) : undefined;
  }
  if (name === CODEMODE_TOOL) {
    const live = sources.codemodeProgress.get(id);
    const { permissions } = lookups;
    return checked(name, projectCodemodeDetails({ status, result, live, permissions }), log);
  }
  if (isPluginToolName(name))
    return result ? projectToolDetails(name, result.details, log) : undefined;
  if (mcpProxyNamespace(name) !== null && result && status !== 'completed') {
    const authDetails = projectMcpAuthRequiredDetails(result.details);
    return authDetails ? checked(name, authDetails, log) : undefined;
  }
  return result && status === 'completed'
    ? projectToolDetails(name, result.details, log)
    : undefined;
}

function checked(
  tool: string,
  details: ToolBlockDetails,
  log?: Pick<Logger, 'debug'>,
): ToolBlockDetails | undefined {
  const { type } = details;
  if (ToolBlockDetailsValidator.Check(details)) return details;
  // Debug level: live projection reruns on every streamed delta and would repeat the entry.
  log?.debug('Dropped tool details that failed the contract.', { tool, type });
  return undefined;
}

/**
 * The product item a completed call created or changed (artifact.ts), beside its details: a call
 * still running, failed, declined or interrupted saved nothing to open. `recorded` holds the
 * branch's `app-artifact` entries by call id. Checked against the contract like details.
 */
export function projectBlockArtifact(
  call: DetailsCall,
  recorded: ReadonlyMap<string, ProductArtifact>,
  log?: Pick<Logger, 'debug'>,
): ProductArtifact | undefined {
  const { id, name, args, status, result } = call;
  if (!result || status !== 'completed') return undefined;
  const artifact = projectArtifact(name, args, result, recorded.get(id));
  if (!artifact || ProductArtifactValidator.Check(artifact)) return artifact;
  log?.debug('Dropped a product artifact that failed the contract.', { tool: name });
  return undefined;
}
