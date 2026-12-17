import type {
  VoiceBridge,
  VoiceControl,
  VoiceEvent,
  VoiceSession,
  VoiceStart,
} from '../../client/voice-contract';

/**
 * One document-owned operation. Permission UI can outlive the surface, and a phase can
 * arrive before the start reply. No event survives a terminal message or a local exit.
 */
export class VoiceChannel {
  private id: VoiceSession | null = null;
  private last = -1;
  private pending: VoiceEvent[] = [];
  private off: () => void;
  private closed = false;
  private multipleTurns = false;
  constructor(
    private voice: VoiceBridge,
    private receive: (event: VoiceEvent) => void,
    private failed: (error: unknown) => void,
  ) {
    this.off = voice.listen((event) => {
      if (!this.id) this.pending.push(event);
      else this.consume(event);
    });
  }
  async start(params: VoiceStart) {
    this.multipleTurns = params.kind === 'call';
    try {
      const id = await this.voice.start(params);
      if (this.closed) {
        await this.voice.control(id, 'cancel');
        return;
      }
      this.id = id;
      for (const event of this.pending) this.consume(event);
      this.pending = [];
    } catch (error) {
      this.fail(error);
    }
  }
  private consume(event: VoiceEvent) {
    if (this.closed || this.id?.sessionId !== event.sessionId || event.seq <= this.last) return;
    if (!this.multipleTurns && this.id.turnId !== event.turnId) return;
    this.last = event.seq;
    this.id = { sessionId: event.sessionId, turnId: event.turnId };
    this.receive(event);
    if (event.kind === 'closed') this.close();
  }
  private fail(error: unknown) {
    if (this.closed) return;
    this.close('cancel');
    this.failed(error);
  }
  control(action: VoiceControl) {
    if (!this.closed && this.id)
      void this.voice.control(this.id, action).catch((error) => this.fail(error));
  }
  close(action?: 'cancel' | 'end' | 'delivered') {
    if (this.closed) return;
    this.closed = true;
    this.off();
    this.pending = [];
    if (this.id && action) void this.voice.control(this.id, action).catch(() => undefined);
  }
}
