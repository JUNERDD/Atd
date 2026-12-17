import type { AgentBridge, TaskDetail } from '../../client/agent/bridge';
import { isActive } from '../../client/agent/task-schema';
import type { VoiceSession } from '../../client/voice-contract';
import i18n from '../../i18n';
import { CallLedger, submittedCallDetail } from './call-ledger';
import { type CallPost, pagePost, promptPost } from './call-results';
import { type CallView, pendingRequest } from './call-state';
import { VoicePluginNavigation } from './open-voice-plugin';
import {
  type Destination,
  type HeldSubmitAgent,
  type QueueMode,
  queueOffer,
  submitTurn,
  type Turn,
  type VoiceContext,
} from './spoken-turn';

export type RunStateSnapshot = {
  activeRunId: string | null;
  latestRunId: string | undefined;
};

export type TaskSyncHost = {
  owner: VoiceSession | null;
  sending: boolean;
  view: () => CallView;
  hasPreview: () => boolean;
  discardReviewFrame: (patch: Partial<CallView>) => Partial<CallView>;
  set: (patch: Partial<CallView>) => void;
  post: (post: CallPost) => void;
  displayOnly: () => void;
};

/** Owns the call's binding to an agent task and active run: receipt reconciliation,
 * pending-request tracking, ledger page collection, and plugin navigation handoff. */
export class CallTaskSync {
  private readonly ledger = new CallLedger();
  private readonly navigation = new VoicePluginNavigation();
  private detail: TaskDetail | null = null;
  private activeRunId: string | null;
  private lastRequest: string | null = null;
  private heardRequest: string | null = null;

  constructor(
    private target: Destination,
    private readonly voiceNavigation: NonNullable<AgentBridge['voiceNavigation']>,
    private readonly collapse: () => void,
  ) {
    this.activeRunId = target.expectedRunId;
  }

  get runId() {
    return this.activeRunId;
  }

  get currentDetail() {
    return this.detail;
  }

  get heardCurrentRequest() {
    return this.heardRequest === this.lastRequest;
  }

  markListening() {
    this.heardRequest = this.lastRequest;
  }

  close() {
    this.navigation.close();
  }

  /** Registers a spoken turn once; returns null for duplicate turnIds. */
  acceptTurn(turnId: string): { changed: boolean; differentQuestion: boolean } | null {
    if (this.ledger.turns.has(turnId)) return null;
    this.ledger.turns.add(turnId);
    return {
      changed: Boolean(this.detail && this.detail.task.runs.at(-1)?.id !== this.activeRunId),
      differentQuestion: this.heardRequest !== this.lastRequest,
    };
  }

  captureRunState(): RunStateSnapshot {
    return {
      activeRunId: this.activeRunId,
      latestRunId: this.detail?.task.runs.at(-1)?.id,
    };
  }

  runStateMatches(snapshot: RunStateSnapshot): boolean {
    return (
      this.activeRunId === snapshot.activeRunId &&
      this.detail?.task.runs.at(-1)?.id === snapshot.latestRunId
    );
  }

  advanceToLatest() {
    const latest = this.detail?.task.runs.at(-1);
    if (latest && latest.id !== this.activeRunId) {
      this.activeRunId = latest.id;
      this.target = { ...this.target, expectedRunId: latest.id };
    }
  }

  submit(
    agent: Pick<HeldSubmitAgent, 'submitHeld'>,
    key: string,
    turn: Turn,
    context: VoiceContext,
    mode?: QueueMode,
  ) {
    return submitTurn(agent, key, 'call', this.target, turn, context, mode);
  }

  acceptReceipt(receipt: TaskDetail, sessionId: string): { taskId: string; working: boolean } {
    const detail = submittedCallDetail(receipt, this.detail);
    const run = detail.task.runs.at(-1);
    if (!run || (run.id !== this.activeRunId && run.voice?.sessionId !== sessionId))
      throw new Error(i18n.t('voice:call.failed'));
    this.activeRunId = run.id;
    this.target = { ...this.target, taskId: detail.task.id, expectedRunId: run.id };
    this.detail = detail;
    return {
      taskId: detail.task.id,
      working: isActive(run.status) && !detail.requests.length,
    };
  }

  follow(detail: TaskDetail, host: TaskSyncHost) {
    this.detail = detail;
    if (!host.owner) return;
    const run = detail.task.runs.at(-1);
    if (!run) return this.navigation.close();
    const queue = queueOffer(run, Boolean(detail.requests.length));
    if (host.view().queue !== queue) host.set({ queue });
    const { sessionId } = host.owner;
    const own = this.ledger.owns(run, sessionId);
    if (!own) host.displayOnly();
    if (run.id !== this.activeRunId) {
      // Only a continuation of a turn this call actually issued may advance its binding.
      if (!own || host.sending) {
        this.navigation.close();
        if (!own && host.view().request) {
          this.lastRequest = null;
          host.set({ request: null });
          host.post({ kind: 'ready' });
        }
        if (!own) this.refreshResults(detail, sessionId, host);
        return;
      }
      this.activeRunId = run.id;
      this.target = { ...this.target, expectedRunId: run.id };
    }
    const { review } = host.view();
    const { request, identity, patch } = pendingRequest(detail.requests, run.id, review);
    if (identity !== this.lastRequest) {
      this.lastRequest = identity;
      host.set(review && host.hasPreview() ? host.discardReviewFrame(patch) : patch);
      if (request) host.post(promptPost(request));
      else if (!review) host.post({ kind: 'working' });
    }
    this.navigation.follow(
      detail.task.id,
      own && !request ? run : null,
      this.voiceNavigation,
      this.collapse,
    );
    if (!request) this.refreshResults(detail, sessionId, host);
  }

  private refreshResults(detail: TaskDetail, sessionId: string, host: TaskSyncHost) {
    const view = host.view();
    const next = this.ledger.collect(detail, sessionId, view);
    if (!next) return;
    const { results, page, brief, silent } = next;
    host.set({ results, page });
    const currentReview = host.view().review;
    host.post(
      pagePost(results, page, {
        ...(brief && !currentReview ? { brief } : {}),
        ...(silent && !currentReview ? { silent: true } : {}),
      }),
    );
  }
}
