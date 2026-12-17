import i18n from '../../i18n';
import type { PermissionRequest } from '../../client/agent/permission-schema';
import type { FileRef } from '../../client/agent/task-schema';
import type { VoiceEvent, VoiceFrame, VoicePhase } from '../../client/voice-contract';
import type { Destination, QueueMode, QueueOffer, Turn } from './spoken-turn';
import type { Result } from './call-results';

export interface CallAttachmentsSnapshot {
  readonly context: string;
  readonly files: readonly FileRef[];
  readonly preview: VoiceFrame | null;
  readonly present: boolean;
}

export type CallView = {
  taskId: string | null;
  phase: VoicePhase;
  muted: boolean;
  speaker: boolean;
  collapsed: boolean;
  manual: boolean;
  sharing: boolean;
  shareArea: string;
  selecting: boolean;
  queue: QueueOffer;
  caption: string;
  captionId: string;
  captions: boolean;
  warning: string;
  review: (Turn & { uncertain?: boolean; reselect?: boolean }) | null;
  attachments: CallAttachmentsSnapshot;
  request: PermissionRequest | null;
  results: Result[];
  page: number;
};

export function initialCallView(
  target: Destination,
  mini: boolean,
  attachments: CallAttachmentsSnapshot,
): CallView {
  return {
    taskId: target.taskId,
    phase: 'preparing',
    muted: false,
    speaker: true,
    collapsed: mini,
    manual: false,
    sharing: false,
    shareArea: '',
    selecting: false,
    queue: target.queue,
    caption: '',
    captionId: '',
    captions: true,
    warning: '',
    review: null,
    attachments,
    request: null,
    results: [],
    page: 0,
  };
}

export function patchView(event: VoiceEvent): Partial<CallView> {
  switch (event.kind) {
    case 'phase':
      return {
        phase: event.phase,
        muted: event.muted,
        speaker: event.speaker,
        collapsed: event.collapsed,
        manual: event.manual,
        sharing: event.sharing,
        shareArea: event.sharing ? (event.shareArea ?? '') : '',
        ...(event.text ? { warning: event.text } : {}),
      };
    case 'preview':
    case 'final':
      return {
        phase: event.phase,
        ...(event.text
          ? { caption: event.text, captionId: `${event.turnId}-user`, warning: '' }
          : {}),
      };
    case 'playback':
      return event.text
        ? { caption: event.text, captionId: `${event.turnId}-agent`, warning: '' }
        : {};
    case 'frame':
      return {
        sharing: event.sharing,
        shareArea: event.sharing ? (event.shareArea ?? '') : '',
      };
    case 'action':
      if (event.action === 'collapse' || event.action === 'expand')
        return { collapsed: event.action === 'collapse' };
      return {};
    case 'level':
    case 'error':
    case 'closed':
      return {};
  }
}

/** A change of run needs a fresh click. A changed question or a non-verbal
 * decision means this transcript can no longer serve as the answer. */
export function reviewForTurn(
  view: CallView,
  turn: Turn,
  {
    required,
    attachments,
    changed,
    differentQuestion,
  }: {
    required: boolean;
    attachments: boolean;
    changed: boolean;
    differentQuestion: boolean;
  },
): Partial<CallView> | null {
  const { queue, request } = view;
  if (!required && !attachments && !changed && !differentQuestion && queue === 'idle' && !request)
    return null;
  const uncertain =
    differentQuestion || request?.kind === 'confirmation' || Boolean(request?.voiceDraft);
  return {
    review: { ...turn, uncertain, reselect: required && !request },
    ...(changed || uncertain ? { warning: i18n.t('voice:ask.changed') } : {}),
  };
}

/** Multiple tools may wait together. Resolve approvals before resuming a spoken question. */
export function pendingRequest(
  requests: readonly PermissionRequest[],
  runId: string,
  review: CallView['review'],
) {
  const pending = requests.filter((request) => request.runId === runId);
  const request =
    pending.find((item) => item.kind === 'confirmation') ??
    pending.find((item) => item.kind === 'input' && item.voiceDraft) ??
    pending[0] ??
    null;
  return {
    request,
    patch: review
      ? { request, review: { ...review, uncertain: true }, warning: i18n.t('voice:ask.changed') }
      : { request },
    identity: request
      ? JSON.stringify([request.taskId, runId, request.id, request.revision])
      : null,
  };
}

/** Validates whether an active review is eligible to be sent right now; returns its trimmed text. */
export function reviewSendText(
  view: CallView,
  ownerTurnId: string | undefined,
  heardSameRequest: boolean,
  mode: QueueMode | undefined,
): string | null {
  const { review, request, queue } = view;
  const text = review?.text.trim() ?? '';
  if (
    !review ||
    !text ||
    review.uncertain ||
    !heardSameRequest ||
    ownerTurnId !== review.turnId ||
    (!request && (mode ? queue !== 'busy' : queue !== 'idle'))
  )
    return null;
  return text;
}

/** Classifies whether a confirmed share-frame screenshot still matches the review that requested it. */
export function reviewFrameStatus(
  view: CallView,
  state: {
    ended: boolean;
    confirmed: boolean;
    turnId: string;
    queue: QueueOffer;
    ownerTurnId: string | undefined;
    runsStable: boolean;
  },
): 'abort' | 'changed' | 'ok' {
  if (state.ended || view.review?.turnId !== state.turnId || view.review.uncertain) return 'abort';
  if (
    !state.confirmed ||
    view.request ||
    view.queue !== state.queue ||
    state.ownerTurnId !== state.turnId ||
    !state.runsStable
  )
    return 'changed';
  return 'ok';
}
