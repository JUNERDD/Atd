import i18n from '../../i18n';
import type { CallParams } from '../../native-bridge/client';
import type { VoiceBridge, VoiceEvent, VoiceFrame } from '../../client/voice-contract';
import type { CallAttachmentsSnapshot, CallView } from './call-state';
import type { Turn, VoiceContext } from './spoken-turn';

type Candidate = {
  params: CallParams<'voice.confirmFrame'>;
  frame: VoiceFrame;
  pointer: boolean;
};

/** Existing attachments already belong to the local resource store. A shared
 * crop is only a preview until the shell approves this exact frame for this turn. */
export class CallAttachments {
  private pending: Candidate | undefined;

  constructor(
    private bridge: VoiceBridge,
    private initial: VoiceContext,
  ) {}

  get present() {
    return Boolean(this.initial.context || this.initial.files?.length || this.pending);
  }

  get preview() {
    return this.pending?.frame;
  }

  get value(): VoiceContext {
    if (!this.pending?.pointer) return this.initial;
    const { x, y, capturedAt } = this.pending.frame;
    const note = i18n.t('voice:call.position', {
      x: Math.round(x * 100),
      y: Math.round(y * 100),
      at: capturedAt,
    });
    return {
      ...this.initial,
      context: [this.initial.context, note].filter(Boolean).join('\n'),
    };
  }

  snapshot(): CallAttachmentsSnapshot {
    const { context, files } = this.value;
    return {
      context: context ?? '',
      files: files ? [...files] : [],
      preview: this.pending?.frame ?? null,
      present: this.present,
    };
  }

  receive(view: CallView, event: VoiceEvent, advanced: boolean): Partial<CallView> {
    const sharingStopped = (event.kind === 'phase' || event.kind === 'frame') && !event.sharing;
    if (!advanced && !sharingStopped && event.kind !== 'frame') return {};
    const previous = this.pending;
    this.pending =
      event.kind === 'frame' && event.sharing && event.frame
        ? {
            params: {
              sessionId: event.sessionId,
              turnId: event.turnId,
              operationId: event.operationId,
              frameId: event.frame.id,
            },
            frame: event.frame,
            pointer: true,
          }
        : undefined;
    if (!view.selecting && !previous && !this.pending && event.kind !== 'frame') return {};
    return {
      selecting: Boolean(event.kind === 'frame' && event.sharing && !event.frame),
      attachments: this.snapshot(),
      ...(this.pending ? { warning: '' } : {}),
    };
  }

  discardFrame(patch?: Partial<CallView>): Partial<CallView> {
    const candidate = this.pending;
    this.pending = undefined;
    if (candidate) void this.bridge.discardFrame(candidate.params).catch(() => undefined);
    return { ...patch, attachments: this.snapshot() };
  }

  clear(patch?: Partial<CallView>): Partial<CallView> {
    this.discardFrame();
    this.initial = {};
    return { ...patch, attachments: this.snapshot() };
  }

  remove(id: string | null): Partial<CallView> {
    if (id === null) {
      this.initial = { files: this.initial.files ?? [] };
      if (this.pending) this.pending.pointer = false;
    } else if (id === this.preview?.id) {
      this.discardFrame();
    } else {
      this.initial = {
        ...this.initial,
        files: this.initial.files?.filter((item) => item.id !== id) ?? [],
      };
    }
    return { attachments: this.snapshot() };
  }

  async confirm(turn: Turn): Promise<VoiceContext | null> {
    const candidate = this.pending;
    if (!candidate) return null;
    const { params } = candidate;
    if (
      params.sessionId !== turn.sessionId ||
      params.turnId !== turn.turnId ||
      params.operationId !== turn.operationId
    )
      return null;
    const { file } = await this.bridge.confirmFrame(params);
    if (this.pending !== candidate) return null;
    const value = this.value;
    this.pending = undefined;
    return { ...value, files: [...(value.files ?? []), file] };
  }
}
