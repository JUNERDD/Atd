import type { SessionManager } from '@earendil-works/pi-coding-agent';
import {
  CONFIRM_DETAIL_CHARS,
  grantKey,
  tierAllows,
  type ConfirmReview,
  type GrantScope,
  type PermissionOutcome,
  type PermissionTier,
  type VoiceApproval,
} from '@atd/agent-contracts';
import type { ConfirmStore } from '../confirms.js';
import { auditUnattended, UNATTENDED_DECLINED } from '../unattended.js';
import { confirmReview, type Reviewer } from './auto-review.js';
import type { CallReviewStore } from './call-review.js';
import { takeForcedAsk } from './forced-ask.js';

/** What the approval gate needs from the task runner; `ServiceToolHost` satisfies it. */
export interface GateHost {
  taskId: string;
  runId: () => string;
  executionId: () => string;
  tier: PermissionTier;
  /** Session grants of the task's runner, keyed by `grantKey(scope)`; shared by every gated tool. */
  grants: Set<string>;
  sessions: SessionManager;
  confirms: ConfirmStore;
  /** Active voice-call review tracker for click-approval and decline recording. */
  callReviews?: CallReviewStore;
  /** The `auto` tier's review (auto-review.ts); consulted only under that tier. */
  review: Reviewer;
  /**
   * Whether the current run is unattended (unattended.ts): nobody answers its confirms, so a call
   * that would wait for one is declined at once instead.
   */
  unattended: () => boolean;
  audit: (entry: Record<string, unknown>) => void;
  setStatus: (status: 'awaiting_input' | 'awaiting_confirmation' | 'running') => void;
}

export interface GateRequest {
  toolCallId: string;
  scope: GrantScope;
  /** English fallback title of the confirm; the renderer labels known scopes itself. */
  title: string;
  /** What the user approves (command, path, arguments); clamped to the confirm bound. */
  detail: string;
  /** The tool call's abort signal, passed through from `execute` (pi may give none). */
  signal?: AbortSignal | undefined;
  /** Bash only: the allowlist entry the confirm offers to add (shell.ts `suggestShellAllowlistEntry`). */
  allowlistEntry?: string;
  /**
   * `false` keeps the scope out of session grants: an existing grant is not consulted and a
   * `session` answer counts as `once` without being cached. Defaults to `true`.
   */
  sessionGrant?: boolean;
  /**
   * `true` asks the user whatever would let the call through otherwise: no session grant, tier or
   * `auto` review applies, and the answer never becomes a grant (as with `sessionGrant: false`).
   * For writes that later runs load as instructions (atd-agents/catalog-writes.ts).
   */
  askAlways?: boolean;
  /** Service-owned handoffs have no Pi tool arguments to identify the approval. */
  voiceApproval?: VoiceApproval;
  /** Error thrown (and returned to the model) when the user declines. */
  declinedMessage?: string;
}

export { CONFIRM_DETAIL_CHARS };

/** How an allowed call was allowed; a decline throws instead. */
export type GateOutcome = Exclude<PermissionOutcome, 'declined'>;

/** Tier, session-grant, confirm and audit decision for one guarded tool call. */
export type Gate = (request: GateRequest) => Promise<GateOutcome>;

const DECLINED = 'The user declined this action.';

/**
 * The service's approval gate, shared by every guarded tool (file tools, grep/find/ls, bash,
 * command saves, web). Order: session grant, then tier, then under `auto` a review of the call,
 * then one confirm; a flagged or failed review falls through to the confirm, and an `askAlways`
 * request goes straight to it. A call a plugin marked (harness/forced-ask.ts) is asked like an
 * `askAlways` request once no session grant covers it; its audit lines carry `forcedBy`, the
 * plugin's id. An unattended run raises no confirm: the call is declined at once
 * and audited as `unattended`. A session answer grants the scope (tool, plus location for file
 * tools) for the rest of the task, including confirms already waiting on it. While a confirm
 * waits its run is `awaiting_confirmation`; once it ends, the run takes the status its other
 * waiting requests give it (`ConfirmStore.runStatus`), `running` only when none waits. Every
 * decision is audited; confirm and review outcomes are also appended as `app-permission` session
 * entries so the transcript shows them after reopen.
 */
export function createGate(host: GateHost): Gate {
  function record(toolCallId: string, scope: GrantScope, outcome: PermissionOutcome): void {
    const call = host.callReviews?.get(host.runId());
    if (call && outcome === 'declined') call.declined = true;
    host.sessions.appendCustomEntry('app-permission', {
      toolCallId,
      runId: host.runId(),
      scope,
      outcome,
      at: Date.now(),
    });
  }

  return async (request) => {
    const { toolCallId, scope } = request;
    const key = grantKey(scope);
    const call = host.callReviews?.get(host.runId());
    const reviewed = call?.requiresClick(scope);
    const askAlways = reviewed || request.askAlways === true;
    if (call && request.detail.length > CONFIRM_DETAIL_CHARS)
      throw new Error('The full target and changes cannot be shown. Review a smaller change.');
    const sessionGrant = !askAlways && (request.sessionGrant ?? true);
    const executionId = host.executionId();
    // Taken whether or not it decides this call, so no later call with the same id inherits it.
    const forced = takeForcedAsk({ taskId: host.taskId, executionId, toolCallId });
    const base = {
      taskId: host.taskId,
      runId: host.runId(),
      executionId,
      tool: key,
      toolCallId,
      ...(askAlways && { askAlways }),
      ...(forced && { forcedBy: forced.pluginId }),
    };
    if (sessionGrant && host.grants.has(key)) {
      host.audit({ ...base, decision: 'grant' });
      return 'grant';
    }
    // Past the session grant a forced ask asks like `askAlways`: neither the tier nor the review
    // lets the call through, and the answer never becomes a session grant.
    const asks = askAlways || forced !== null;
    const caches = sessionGrant && forced === null && !call;
    if (!asks && tierAllows(host.tier, scope)) {
      host.audit({ ...base, decision: 'tier' });
      return 'tier';
    }
    let review: ConfirmReview | undefined;
    const unattended = host.unattended();
    if (!asks && host.tier === 'auto') {
      const verdict = await host.review(
        { scope, detail: request.detail, unattended },
        request.signal,
      );
      host.audit({ ...base, decision: `review-${verdict.decision}`, reason: verdict.reason });
      if (verdict.decision === 'allow') {
        record(toolCallId, scope, 'reviewed');
        return 'reviewed';
      }
      review = confirmReview(verdict);
    }
    if (unattended) {
      auditUnattended(host.audit, { ...base, kind: 'confirm', title: request.title });
      record(toolCallId, scope, 'declined');
      throw new Error(UNATTENDED_DECLINED);
    }
    try {
      const answer = await host.confirms.request(
        {
          taskId: host.taskId,
          runId: base.runId,
          executionId: base.executionId,
          toolCallId,
          kind: 'confirmation',
          ...(call && { voiceApproval: request.voiceApproval ?? 'action' }),
          scope,
          title: request.title,
          detail: request.detail.slice(0, CONFIRM_DETAIL_CHARS),
          ...(request.allowlistEntry ? { allowlistEntry: request.allowlistEntry } : {}),
          ...(review ? { review } : {}),
          // The card names the plugin that asked and its reason (C30).
          ...(forced ? { forcedBy: forced } : {}),
          // The card offers no session grant for an answer this gate never caches.
          ...(askAlways ? { askAlways: true } : {}),
        },
        request.signal,
        {
          // A request no session grant answers is not settled by another call's grant either.
          ownAnswerOnly: !caches,
          // Once listed, so a parallel call whose confirm ends meanwhile sees this one waiting.
          listed: () => host.setStatus('awaiting_confirmation'),
        },
      );
      if (!('decision' in answer) || answer.decision === 'declined') {
        host.audit({ ...base, decision: 'declined' });
        record(toolCallId, scope, 'declined');
        throw new Error(request.declinedMessage ?? DECLINED);
      }
      const outcome = answer.decision === 'session' && caches ? 'session' : 'once';
      host.audit({ ...base, decision: outcome });
      record(toolCallId, scope, outcome);
      // Only the answer that creates the grant sweeps: the confirms it settles come back here as
      // `session` too, while the ledger still lists them, and must not settle them again.
      if (outcome === 'session' && !host.grants.has(key)) {
        host.grants.add(key);
        await host.confirms.grantPending(host.taskId, key);
      }
      return outcome;
    } finally {
      // Parallel calls (reads, subagents) wait at once: the run waits while any request does.
      host.setStatus(host.confirms.runStatus(host.taskId, base.runId));
    }
  };
}
