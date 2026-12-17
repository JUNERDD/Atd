import type { VoiceBridge, VoiceCall, VoiceSession } from '../../client/voice-contract';
import type { CallView } from './call-state';
import { promptPost, type CallPost } from './call-results';

function withContext(post: CallPost, view: CallView, runId: string | null): CallPost {
  const taskId = view.taskId;
  switch (post.kind) {
    case 'working':
    case 'ready':
      return {
        ...post,
        ...((post.taskId ?? taskId) ? { taskId: post.taskId ?? taskId! } : {}),
        ...((post.runId ?? runId) ? { runId: post.runId ?? runId! } : {}),
      };
    case 'answer':
    case 'receipt':
      return {
        ...post,
        ...((post.taskId ?? taskId) ? { taskId: post.taskId ?? taskId! } : {}),
      };
    case 'approval':
    case 'draft':
    case 'question':
    case 'retryDecision':
      return post;
  }
}

function isRequestPost(post: CallPost): boolean {
  return (
    post.kind === 'approval' ||
    post.kind === 'draft' ||
    post.kind === 'question' ||
    post.kind === 'retryDecision'
  );
}

/** Native capture may rotate to another turn while the task is settling. Only the
 * current prompt can hold the microphone. Rebind it if an interruption won the race. */
export class CallFeedback {
  private advancing = false;
  private held = false;
  private deferred: CallPost | null = null;

  constructor(private readonly bridge: VoiceBridge) {}

  /** A different task run took over before the media turn opened. The old
   * result is still readable, but can no longer speak or release the mic. */
  displayOnly() {
    if (this.deferred?.kind === 'answer') {
      const { brief: _brief, ...rest } = this.deferred;
      this.deferred = rest;
    } else if (this.deferred?.kind === 'receipt') {
      this.deferred = { ...this.deferred, kind: 'answer' };
    }
  }

  send(binding: VoiceSession, view: CallView, runId: string | null, post: CallPost) {
    const message = withContext(post, view, runId);
    if (this.advancing) {
      const pending = this.deferred;
      // Inserting an earlier card only changes this result's page number. Do
      // not turn its one pending delivery into a silent visual refresh.
      if (
        (pending?.kind === 'answer' || pending?.kind === 'receipt') &&
        message.kind === 'answer' &&
        !message.brief &&
        !view.review &&
        pending.taskId === message.taskId &&
        pending.runId === message.runId &&
        pending.title === message.title &&
        pending.body === message.body
      ) {
        this.deferred =
          pending.kind === 'receipt'
            ? { ...pending, page: message.page, total: message.total }
            : { ...pending, page: message.page, total: message.total };
      } else {
        this.deferred = message;
      }
      return;
    }
    // A waiting receipt or the release of a held microphone opens a new media turn.
    // A manually paused device can stay on this turn until its next explicit Resume.
    this.advancing =
      (post.kind === 'working' || post.kind === 'ready') &&
      (view.phase === 'waiting' || (view.phase === 'paused' && this.held));
    this.held = post.kind === 'approval' || post.kind === 'draft';
    this.bridge.call({ ...binding, ...message } as VoiceCall);
  }

  advance(binding: VoiceSession, view: CallView, runId: string | null) {
    const pending = this.deferred;
    this.advancing = false;
    this.deferred = null;
    this.held = false;
    if (view.request) this.send(binding, view, runId, promptPost(view.request));
    else if (pending && !isRequestPost(pending)) this.send(binding, view, runId, pending);
  }
}
