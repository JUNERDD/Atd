import type { TaskDetail } from '../../client/agent/bridge';
import type {
  VoiceBridge,
  VoiceControl,
  VoiceEvent,
  VoiceSession,
} from '../../client/voice-contract';
import { showErrorToast } from '../../components/toast-store';
import i18n from '../../i18n';
import { showPanel } from '../agent/use-panel-window';
import { CallAttachments } from './call-attachments';
import { CallDecisions } from './call-decisions';
import { CallFeedback } from './call-feedback';
import { type CallPost, pagePost, promptPost } from './call-results';
import {
  type CallView,
  initialCallView,
  patchView,
  reviewForTurn,
  reviewFrameStatus,
  reviewSendText,
} from './call-state';
import { CallTaskSync } from './call-task-sync';
import { VoiceChannel } from './channel';
import {
  type CallAgentBridge,
  type Destination,
  finalTurn,
  type QueueMode,
  type Turn,
  type VoiceContext,
} from './spoken-turn';

/** One live call, independent of the panel's visible task and of its draft. Only its
 * own accepted turns confer permission to send a short brief to the media provider. */
export class CallSession {
  readonly key = crypto.randomUUID();
  readonly started = Date.now();
  toggleCaptions = () => this.set({ captions: !this.view.captions });
  private readonly positions = new Map<string, number>();
  private readonly channel: VoiceChannel;
  private readonly listeners = new Set<() => void>();
  private readonly feedback: CallFeedback;
  private readonly attachments: CallAttachments;
  private readonly decisions: CallDecisions;
  private readonly task: CallTaskSync;
  private view: CallView;
  private owner: VoiceSession | null = null;
  private currentLevel = 0;
  private ended = false;
  private sending = false;
  readonly getLevel = () => this.currentLevel;

  constructor(
    bridge: VoiceBridge,
    private agent: CallAgentBridge,
    target: Destination,
    context: VoiceContext,
    mini: boolean,
    private onEnd: (error?: unknown) => void,
  ) {
    const { taskId, expectedRunId } = target;
    this.attachments = new CallAttachments(bridge, context);
    this.feedback = new CallFeedback(bridge);
    this.decisions = new CallDecisions(bridge);
    this.task = new CallTaskSync(target, agent.voiceNavigation, () => this.control('collapse'));
    this.view = initialCallView(target, mini, this.attachments.snapshot());
    this.channel = new VoiceChannel(
      bridge,
      (event) => this.receive(event),
      (error) => this.end(error),
    );
    void this.channel.start({
      kind: 'call',
      mini,
      ...(taskId ? { taskId } : {}),
      ...(expectedRunId ? { expectedRunId } : {}),
    });
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  snapshot = () => this.view;
  get binding() {
    return this.owner;
  }
  getPosition(key: string): number {
    return this.positions.get(key) ?? 0;
  }
  setPosition(key: string, top: number): void {
    this.positions.set(key, top);
  }
  private set(patch: Partial<CallView>) {
    if (this.ended) return;
    this.view = { ...this.view, ...patch };
    this.listeners.forEach((fn) => fn());
  }
  control = (action: VoiceControl) => {
    if (action === 'stopSharing' || action === 'share') {
      this.set(
        this.attachments.discardFrame({
          selecting: action === 'share' && Boolean(this.view.review),
        }),
      );
    }
    this.channel.control(action);
  };
  end = (error?: unknown) => {
    if (this.ended) return;
    this.ended = true;
    this.currentLevel = 0;
    this.attachments.clear();
    this.task.close();
    this.channel.close('end');
    this.agent.releaseTaskHold(this.key);
    this.onEnd(error);
  };
  private post(post: CallPost) {
    if (this.ended || !this.owner) return;
    this.feedback.send(this.owner, this.view, this.task.runId, post);
  }
  private receive(event: VoiceEvent) {
    const { sessionId, turnId, kind } = event;
    const first = !this.owner;
    const advanced = this.owner?.turnId !== turnId;
    this.owner = { sessionId, turnId };
    if (kind === 'closed') return this.end();
    if (kind === 'error') return this.end(new Error(event.text || i18n.t('voice:call.failed')));
    if (kind === 'level') {
      this.currentLevel = event.level;
      return;
    }
    if (kind === 'phase' && event.phase !== this.view.phase) this.currentLevel = 0;
    this.set({
      ...patchView(event),
      ...this.attachments.receive(this.view, event, advanced),
    });
    if (advanced) this.feedback.advance(this.owner, this.view, this.task.runId);
    if (kind === 'phase' && event.phase === 'listening') this.task.markListening();
    if (first && this.task.currentDetail) this.follow(this.task.currentDetail);
    if (kind === 'action') {
      if (event.action === 'previous' || event.action === 'next')
        this.page(this.view.page + (event.action === 'previous' ? -1 : 1));
      if (event.action === 'approve' || event.action === 'deny')
        void this.decisions.act(
          event,
          () => (this.ended ? null : this.view.request),
          () => this.control('expand'),
        );
      return;
    }
    if (kind !== 'final') return;
    const turn = finalTurn(event);
    const flags = turn ? this.task.acceptTurn(turnId) : null;
    if (!turn || !flags) return;
    const review = reviewForTurn(this.view, turn, {
      required: event.review,
      attachments: this.attachments.present,
      ...flags,
    });
    if (review) {
      this.set(review);
      if (this.view.collapsed) void showPanel().then(() => this.control('expand'));
    } else void this.deliver(turn);
  }

  editReview(text: string) {
    const { review, selecting } = this.view;
    if (review && !selecting && !review.uncertain) this.set({ review: { ...review, text } });
  }
  removeAttachment(id: string | null) {
    const { review, selecting } = this.view;
    if (!review || selecting || review.uncertain) return;
    this.set(this.attachments.remove(id));
  }
  review = async (
    review: NonNullable<CallView['review']>,
    action: 'cancel' | 'text' | 'send',
    mode?: QueueMode,
  ) => {
    const currentReview = this.view.review;
    if (
      this.ended ||
      this.view.selecting ||
      currentReview?.turnId !== review.turnId ||
      this.sending
    )
      return;
    if (action === 'cancel') {
      this.set(this.attachments.clear({ review: null }));
      this.post({ kind: 'ready' });
      if (this.view.request) this.post(promptPost(this.view.request));
      return;
    }
    const text = reviewSendText(this.view, this.owner?.turnId, this.task.heardCurrentRequest, mode);
    if (!text) return;
    if (action === 'text') this.attachments.clear();
    if ((this.view.request || mode) && this.attachments.present) return;
    const { queue } = this.view;
    let context = this.attachments.value;
    if (this.attachments.preview) {
      const runState = this.task.captureRunState();
      this.set({ selecting: true });
      const confirmed = await this.attachments.confirm(currentReview).catch(() => null);
      const status = reviewFrameStatus(this.view, {
        ended: this.ended,
        confirmed: Boolean(confirmed),
        turnId: currentReview.turnId,
        queue,
        ownerTurnId: this.owner?.turnId,
        runsStable: this.task.runStateMatches(runState),
      });
      if (status === 'abort') return;
      if (status === 'changed' || !confirmed) {
        this.set(
          this.attachments.discardFrame({
            selecting: false,
            warning: i18n.t('voice:call.frameChanged'),
          }),
        );
        return;
      }
      context = confirmed;
    }
    this.task.advanceToLatest();
    this.set({ review: null, selecting: false, attachments: this.attachments.snapshot() });
    void this.deliver({ ...currentReview, text }, mode, context);
  };

  private async deliver(turn: Turn, mode?: QueueMode, context: VoiceContext = {}) {
    if (this.ended || this.sending || this.owner?.turnId !== turn.turnId) return;
    this.sending = true;
    const request = this.view.request;
    try {
      if (request) {
        await this.decisions.answer(request, turn.text, context);
        // The matching request removal in follow() releases the native turn.
        return;
      }
      const receipt = await this.task.submit(this.agent, this.key, turn, context, mode);
      if (this.ended) return;
      const cleared = this.attachments.clear();
      const accepted = this.task.acceptReceipt(receipt, turn.sessionId);
      this.set({
        ...cleared,
        taskId: accepted.taskId,
        ...(mode ? { warning: i18n.t('voice:ask.queued') } : {}),
      });
      if (accepted.working) this.post({ kind: 'working' });
    } catch (error) {
      if (!this.ended) {
        showErrorToast(error);
        // An uncertain queue receipt must not be retried. Keep the words
        // copyable and wait for the user to check the original task.
        this.set({
          warning: i18n.t('voice:call.check'),
          review: { ...turn, uncertain: true },
          attachments: this.attachments.snapshot(),
        });
        if (this.view.collapsed) void showPanel().then(() => this.control('expand'));
      }
    } finally {
      this.sending = false;
      if (this.ended) this.agent.releaseTaskHold(this.key);
      else if (this.task.currentDetail) this.follow(this.task.currentDetail);
    }
  }

  page = (page: number) => {
    const { results, request } = this.view;
    if (request || this.view.review || !results[page]) return;
    this.set({ page });
    this.post(pagePost(results, page));
  };

  follow = (detail: TaskDetail) => {
    if (this.ended || detail.task.id !== this.view.taskId) return;
    this.task.follow(detail, {
      owner: this.owner,
      sending: this.sending,
      view: () => this.view,
      hasPreview: () => Boolean(this.attachments.preview),
      discardReviewFrame: (patch) => this.attachments.discardFrame({ ...patch, selecting: false }),
      set: (patch) => this.set(patch),
      post: (post) => this.post(post),
      displayOnly: () => this.feedback.displayOnly(),
    });
  };
}
