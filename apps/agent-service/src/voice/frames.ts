import { setTimeout as wait } from 'node:timers/promises';
import type { WebSocket } from '@fastify/websocket';
import {
  parse,
  VoiceControlFrameSchema,
  VoiceResponseFrameSchema,
  type VoiceResponseFrame,
} from '@atd/agent-contracts';
import { VoiceFault } from './faults.js';
import type { AudioRoute } from './providers/protocol.js';

type WithoutSeq<T> = T extends VoiceResponseFrame ? Omit<T, 'seq'> : never;
const frameSize = 64 * 1024;

/** Binary frames count bytes only. Control sequences are independent in each direction. */
export class VoiceFrames {
  private received = 0;
  private sent = 0;
  private shortFrame = false;
  private started = 0;
  private pending = Promise.resolve();
  private scheduledUntil = 0;
  private outputSize = 0;
  inputBytes = 0;
  outputBytes = 0;
  constructor(private socket: WebSocket) {}
  control(data: Buffer) {
    if (data.length > 256 * 1024) throw new VoiceFault('format');
    try {
      const frame = parse(VoiceControlFrameSchema, JSON.parse(data.toString('utf8')));
      if (frame.seq !== ++this.received) throw new VoiceFault('invalidResponse');
      return frame;
    } catch {
      throw new VoiceFault('format');
    }
  }
  send(frame: WithoutSeq<VoiceResponseFrame>) {
    const message = parse(VoiceResponseFrameSchema, { ...frame, seq: this.sent + 1 });
    this.sent++;
    this.socket.send(JSON.stringify(message));
  }
  start() {
    this.inputBytes = 0;
    this.outputBytes = 0;
    this.outputSize = 0;
    this.pending = Promise.resolve();
    this.scheduledUntil = 0;
    this.shortFrame = false;
    this.started = performance.now();
  }
  input(chunk: Buffer, route: AudioRoute, limitMs: number) {
    this.inputBytes += chunk.length;
    if (!chunk.length || chunk.length > frameSize || this.inputBytes > 4 * 1024 * 1024)
      throw new VoiceFault('format');
    if (route.profile.format === 'wav') return;
    const rate = route.rate;
    if (
      this.shortFrame ||
      chunk.length % 2 ||
      chunk.length > rate / 5 ||
      this.inputBytes > (rate * limitMs) / 500
    )
      throw new VoiceFault('format');
    // A short frame can only be the tail of a capture.
    this.shortFrame = chunk.length < rate / 25;
    if (this.inputBytes > (rate * (performance.now() - this.started + 2000)) / 500)
      throw new VoiceFault('busy');
  }
  /** Pace PCM by the negotiated sample rate. A late upstream packet never earns burst credit. */
  output(
    chunk: Buffer,
    route: AudioRoute,
    signal: AbortSignal,
    progress: () => void,
    fail: (error: unknown) => void,
  ) {
    const { format } = route.profile;
    this.outputSize += chunk.length;
    if (
      !chunk.length ||
      this.outputSize > 16 * 1024 * 1024 ||
      (format === 'pcm16' && chunk.length % 2)
    )
      throw new VoiceFault('format');
    const pcm = format === 'pcm16';
    const size = pcm ? 9600 : frameSize; // At most 200 ms per PCM buffer.
    this.pending = this.pending
      .then(async () => {
        for (let offset = 0; offset < chunk.length; offset += size) {
          if (signal.aborted) return;
          const packet = chunk.subarray(offset, offset + size);
          if (pcm) {
            const duration = packet.length / 48;
            const delay = this.scheduledUntil + duration - performance.now() - 2000;
            if (delay > 0) await wait(Math.ceil(delay), undefined, { signal });
            if (signal.aborted) return;
            this.scheduledUntil = Math.max(this.scheduledUntil, performance.now()) + duration;
          }
          if (this.socket.bufferedAmount + packet.length > (pcm ? 96000 : 16 * 1024 * 1024))
            throw new VoiceFault('busy');
          if (!this.outputBytes) this.send({ type: 'audioStart', format, rate: pcm ? 24000 : 0 });
          this.socket.send(packet);
          this.outputBytes += packet.length;
          progress();
        }
      })
      .catch((error) => {
        if (!signal.aborted) fail(error);
      });
  }

  drain() {
    return this.pending;
  }
}
