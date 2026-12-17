import { randomUUID } from 'node:crypto';
import {
  CONFIRM_DETAIL_CHARS,
  errorMessage,
  mcpCapabilityId,
  type ConfirmReview,
  type ForcedAsk,
  type McpServerConfig,
} from '@atd/agent-contracts';
import type { ConfirmStore } from '../confirms.js';
import type { Logger } from '../logging.js';
import { unattendedMcpCall } from '../unattended.js';
import { McpError, type OperationContext } from './errors.js';
import { matchToolPattern } from './servers.js';

/**
 * Service-claimed MCP approval (D6). Facade tool calls approve per
 * operation through the task ConfirmStore (`allow_once`/`deny`); a `session`
 * answer is downgraded to once and NEVER cached. The facade is the only
 * caller of `tools/call`, so no other path can reach a tool unapproved.
 */

export interface McpApprovalContext {
  taskId: string;
  runId: string;
  executionId: string;
  toolCallId: string;
  serverId: string;
  connectionId: string;
  toolName: string;
  origin: string;
  args: Record<string, unknown>;
  /** Explicit voice-call approval tag when raised from an active voice-call runner proxy. */
  voiceApproval?: 'action';
  /** What the `auto` tier's review said before this confirm, shown on it. */
  review?: ConfirmReview;
  /**
   * The operation's run is unattended (unattended.ts): nobody answers a confirm. The run's own
   * audit records the refusal (pi-session-mcp.ts `mcpPreapproval`).
   */
  unattended?: boolean;
  /** The plugin that marked the call for this confirm (`OperationContext.forcedBy`); the card names it. */
  forcedBy?: ForcedAsk;
  /** The operation's run status while the confirm waits (`OperationContext.setStatus`). */
  setStatus?: (status: 'awaiting_confirmation' | 'running') => void;
}

export class McpApprovalBroker {
  constructor(
    private readonly confirms: ConfirmStore,
    private readonly audit: (entry: Record<string, unknown>) => void,
    private readonly log: Logger,
  ) {}

  /** Whether a tool call needs a per-op prompt under the server policy. */
  static approvalRequired(
    policy: boolean | string[],
    toolName: string,
    candidates: string[] = [],
  ): boolean {
    if (policy === true) return true;
    if (policy === false || policy.length === 0) return false;
    return matchToolPattern(policy, [toolName, ...candidates]);
  }

  /**
   * Enforces server policy, plugin `forcedBy`, voice-call click constraints (`op.callApproval`),
   * task-tier preapproval, and per-operation confirmation for one validated tool call.
   */
  async approve(
    op: OperationContext,
    record: McpServerConfig,
    toolName: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<void> {
    const serverId = record.serverId;
    const call = op.callApproval?.();
    const askAlways = call?.askAlways === true;
    if (
      !askAlways &&
      op.forcedBy === undefined &&
      !McpApprovalBroker.approvalRequired(record.approveTools, toolName)
    ) {
      this.audit({
        taskId: op.taskId,
        runId: op.runId,
        executionId: op.executionId,
        operationId: op.operationId,
        server: serverId,
        tool: toolName,
        decision: 'policy-allow',
      });
      return;
    }
    // The preapproval audits its own decision; a refused one hands its review to the confirm.
    const preapproval = askAlways ? undefined : await op.preapprove?.(signal);
    if (preapproval?.allowed) return;
    const decision = await this.decide(
      {
        taskId: op.taskId,
        runId: op.runId,
        executionId: op.executionId,
        toolCallId: op.toolCallId ?? randomUUID(),
        serverId,
        connectionId: record.connectionId,
        toolName,
        origin: 'facade',
        args: input,
        ...(call ? { voiceApproval: call.voiceApproval } : {}),
        ...(preapproval?.review ? { review: preapproval.review } : {}),
        ...(preapproval?.unattended ? { unattended: true } : {}),
        ...(op.forcedBy ? { forcedBy: op.forcedBy } : {}),
        ...(op.setStatus ? { setStatus: op.setStatus } : {}),
      },
      signal,
    );
    if (decision === 'deny') {
      call?.onDeny();
      throw new McpError(
        'forbidden',
        serverId,
        `The user declined MCP tool ${toolName} on ${serverId}.`,
      );
    }
  }

  /**
   * Decides one operation via the task confirm channel. Abort propagates
   * (run cancel); expiry and decline both deny without caching. While the
   * confirm waits, the run shows `awaiting_confirmation`, as for the service
   * gate's confirms (harness/gate.ts), and `running` once it settles. An
   * unattended operation raises no confirm: it is denied at once with a
   * `forbidden` error that says nobody was present to approve it.
   */
  async decide(ctx: McpApprovalContext, signal?: AbortSignal): Promise<'allow_once' | 'deny'> {
    const capability = mcpCapabilityId(ctx.connectionId, ctx.toolName);
    const base = {
      taskId: ctx.taskId,
      runId: ctx.runId,
      executionId: ctx.executionId,
      tool: capability,
      toolCallId: ctx.toolCallId,
      server: ctx.serverId,
      origin: ctx.origin,
    };
    if (ctx.unattended) {
      this.audit({ ...base, decision: 'deny', reason: 'unattended' });
      throw new McpError('forbidden', ctx.serverId, unattendedMcpCall(ctx.serverId, ctx.toolName));
    }
    const voice = ctx.voiceApproval !== undefined;
    const detail = JSON.stringify({ server: ctx.serverId, tool: ctx.toolName, args: ctx.args });
    if (voice && detail.length > CONFIRM_DETAIL_CHARS)
      throw new McpError(
        'bad_request',
        ctx.serverId,
        'The full change cannot be shown for approval.',
      );
    ctx.setStatus?.('awaiting_confirmation');
    try {
      const answer = await this.confirms.request(
        {
          taskId: ctx.taskId,
          runId: ctx.runId,
          executionId: ctx.executionId,
          toolCallId: ctx.toolCallId,
          kind: 'confirmation',
          // v1.1 mcp scope carries the MCP identity; the server/tool detail
          // rides in title/detail, and no grant is ever cached for MCP.
          scope: { tool: 'mcp' },
          title: `MCP ${ctx.serverId} / ${ctx.toolName}`,
          detail: voice ? detail : detail.slice(0, 20000),
          ...(ctx.voiceApproval ? { voiceApproval: ctx.voiceApproval } : {}),
          ...(ctx.review ? { review: ctx.review } : {}),
          ...(ctx.forcedBy ? { forcedBy: ctx.forcedBy } : {}),
        },
        signal,
      );
      if (!('decision' in answer) || answer.decision === 'declined') {
        this.audit({ ...base, decision: 'deny' });
        return 'deny';
      }
      // `session` answers downgrade to once: no shared-session cache, ever.
      this.audit({ ...base, decision: 'allow_once', answered: answer.decision });
      return 'allow_once';
    } catch (error) {
      if (signal?.aborted) throw error;
      this.log.warn('MCP approval lapsed; denying the operation.', {
        server: ctx.serverId,
        tool: ctx.toolName,
        error: errorMessage(error),
      });
      this.audit({ ...base, decision: 'deny', reason: 'lapsed' });
      return 'deny';
    } finally {
      ctx.setStatus?.('running');
    }
  }
}
