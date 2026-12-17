import type { WebSocket } from '@fastify/websocket';
import type { VoiceControlFrame, VoiceFaultCode, VoiceOpen } from '@atd/agent-contracts';
import { VoiceAccess, type VoiceRoute } from './access.js';
import { classify, VoiceFault } from './faults.js';
import { VoiceFrames } from './frames.js';
import { openDuplex, openInput } from './providers/index.js';
import type { AudioRoute, DuplexSession, Input, Media } from './providers/protocol.js';
import { finishInputTurn, runSpeakTurn, runTransformTurn } from './session-turns.js';

type Phase =
  | 'new'
  | 'opening'
  | 'listening'
  | 'output'
  | 'transform'
  | 'finishing'
  | 'waiting'
  | 'speaking'
  | 'playback'
  | 'verifying'
  | 'ended';

/** The shell owns one operation and its consent. A call may begin a fresh turn after delivery. */
export class VoiceSession {
  private readonly lifetime = new AbortController();
  private duplex?: DuplexSession;
  private readonly frames: VoiceFrames;
  private phase: Phase = 'new';
  private current = new AbortController();
  private route?: VoiceRoute;
  private input?: Input;
  private timeout?: NodeJS.Timeout;
  private limitMs = 60000;
  private tokens = 0;
  private fileMs = 0;
  private readonly turns = new Set<string>();
  private spoken = false;
  open?: VoiceOpen;

  constructor(
    private socket: WebSocket,
    private access: VoiceAccess,
  ) {
    this.frames = new VoiceFrames(socket);
    this.watch(10000);
    socket.on('close', () => this.close());
    socket.on('error', () => this.close());
    socket.on('message', (data, binary) => {
      if (this.phase === 'ended') return;
      if (!Buffer.isBuffer(data)) {
        this.fail('format');
        return;
      }
      try {
        if (binary) {
          if (this.phase !== 'listening' || this.route?.kind !== 'audio' || !this.input)
            throw new VoiceFault('format');
          if (!this.frames.inputBytes && this.open?.purpose === 'call')
            this.watch(this.limitMs + 10000);
          this.frames.input(data, this.route, this.limitMs);
          this.input.push(data);
        } else {
          const pending = this.control(this.frames.control(data));
          const generation = this.current;
          void pending.catch((error) => {
            if (generation === this.current) this.fail(classify(error));
          });
        }
      } catch (error) {
        this.fail(classify(error));
      }
    });
  }

  private watch(ms: number) {
    clearTimeout(this.timeout);
    this.timeout = setTimeout(() => this.fail('timeout'), ms);
  }

  private async record(error?: VoiceFaultCode) {
    const request = this.open;
    if (request?.purpose !== 'trial' || !this.route || error === 'cancelled') return;
    await this.access.store.verify(
      request.connectionId,
      request.configRevision,
      request.profileId,
      error,
      this.phase === 'verifying' ? this.current.signal : undefined,
    );
  }

  fail(code: VoiceFaultCode) {
    if (this.phase === 'ended') return;
    if (this.phase !== 'verifying') void this.record(code).catch(() => {});
    if (this.socket.readyState === this.socket.OPEN)
      this.frames.send({
        type: 'fault',
        code,
        retryable: ['busy', 'timeout', 'network', 'rateLimit'].includes(code),
      });
    this.close();
  }

  private close() {
    if (this.phase === 'ended') return;
    this.phase = 'ended';
    clearTimeout(this.timeout);
    this.current.abort();
    this.lifetime.abort();
    this.socket.close();
  }

  private media(route: AudioRoute): Media {
    const { signal } = this.current;
    return {
      signal,
      route,
      preview: (snapshot) => {
        if (signal.aborted) return;
        if (typeof snapshot !== 'string' || snapshot.length > 16384)
          throw new VoiceFault('invalidResponse');
        this.frames.send({ type: 'preview', snapshot });
      },
      audio: (chunk) => {
        if (signal.aborted || this.phase !== 'speaking') return;
        this.frames.output(
          chunk,
          route,
          signal,
          () => this.watch(15000),
          (error) => this.fail(classify(error)),
        );
      },
      drain: () => this.frames.drain(),
      fail: (error) => {
        if (!signal.aborted) this.fail(classify(error));
      },
      usage: (tokens, fileMs = 0) => {
        if (signal.aborted) return;
        if (Number.isSafeInteger(tokens) && tokens > 0) this.tokens += tokens;
        this.fileMs += fileMs;
      },
    };
  }

  private async start(request: VoiceOpen) {
    this.phase = 'opening';
    this.watch(10000);
    const { signal } = this.current;
    this.route ??= await this.access.open(request, this.lifetime.signal);
    signal.throwIfAborted();
    this.open = request;
    this.turns.add(request.turnId);
    this.spoken = false;
    this.limitMs = request.purpose === 'trial' ? 5000 : 60000;
    const route = this.route;
    if (route.kind === 'text') this.phase = 'transform';
    else if (request.direction === 'output') this.phase = 'output';
    else {
      const media = this.media(route);
      if (request.direction === 'duplex') {
        this.duplex ??= await openDuplex(
          { ...media, fail: (error) => this.fail(classify(error)) },
          this.lifetime.signal,
        );
        this.input = await this.duplex.begin(media, this.limitMs);
      } else this.input = await openInput(media, this.limitMs);
      signal.throwIfAborted();
      this.phase = 'listening';
    }
    this.frames.start();
    this.frames.send({
      type: 'ready',
      channels: 1,
      format: route.kind === 'text' ? 'text' : route.profile.format,
      rate: route.kind === 'text' ? 0 : route.rate,
      limitMs: route.kind === 'text' ? 15000 : this.limitMs,
      partial:
        this.phase === 'listening' && route.kind === 'audio' && route.profile.format === 'pcm16',
    });
    this.watch(
      request.purpose === 'call'
        ? 300000
        : this.phase === 'listening'
          ? this.limitMs + 10000
          : 15000,
    );
  }

  private next(phase: 'waiting' | 'output' = 'waiting') {
    this.current.abort();
    this.current = new AbortController();
    this.tokens = 0;
    this.fileMs = 0;
    this.phase = phase;
    this.watch(phase === 'output' ? 15000 : 300000);
  }

  private finish() {
    if (this.open?.purpose === 'call') this.next();
    else this.close();
  }

  private async verify() {
    this.phase = 'verifying';
    try {
      await this.record();
    } catch (error) {
      // The provider already completed. A local storage failure is not a network retry.
      throw new VoiceFault(classify(error, 'unavailable'));
    }
    this.current.signal.throwIfAborted();
  }

  private done() {
    const bytes = this.frames.outputBytes;
    const audioMs =
      this.route?.kind === 'audio' && this.route.profile.format === 'pcm16'
        ? Math.round(bytes / 48)
        : this.fileMs;
    this.frames.send({ type: 'done', bytes, usage: { tokens: this.tokens, audioMs } });
    // Transport completion cannot certify decoding or playback on the target device.
    if (this.open?.purpose === 'trial') {
      this.phase = 'playback';
      this.watch(30000);
      return;
    }
    this.finish();
  }

  private async control(frame: VoiceControlFrame) {
    if (frame.type === 'cancel') return this.fail('cancelled');
    if (this.phase === 'new' && frame.type === 'open') {
      this.open = frame;
      return this.start(frame);
    }
    const request = this.open;
    const route = this.route;
    if (!request || !route) throw new VoiceFault('format');
    if (frame.type === 'played' && this.phase === 'playback') {
      if (!frame.success || frame.bytes !== this.frames.outputBytes) throw new VoiceFault('format');
      await this.verify();
      this.frames.send({ type: 'verified' });
      return this.close();
    }
    // A call trial gets one transcript and one fixed sample, never call controls or a new turn.
    const duplex = request.purpose === 'call';
    if (duplex && this.phase === 'listening') {
      // A brief may arrive while the shell is armed for the next turn. Never discard real
      // speech to play it. Only an explicit mute, interruption or approval can discard input.
      if (frame.type === 'interrupt' && !frame.playedSamples) {
        if (this.frames.inputBytes) this.duplex?.clear();
        this.next();
        return;
      }
      if (frame.type === 'speak' && !this.frames.inputBytes) this.next();
    }
    if (
      duplex &&
      this.phase === 'waiting' &&
      frame.type === 'interrupt' &&
      !this.spoken &&
      !frame.playedSamples
    )
      return;
    const { signal } = this.current;
    if (
      frame.type === 'finish' &&
      this.phase === 'listening' &&
      this.input &&
      route.kind === 'audio'
    ) {
      this.phase = 'finishing';
      this.watch(15000);
      const outcome = await finishInputTurn({
        input: this.input,
        access: this.access,
        request,
        route,
        frames: this.frames,
        bytes: frame.bytes,
        tokens: () => this.tokens,
        fileMs: () => this.fileMs,
        signal,
        verify: () => this.verify(),
      });
      return outcome === 'output' ? this.next('output') : this.finish();
    }
    if (frame.type === 'transform' && this.phase === 'transform' && route.kind === 'text') {
      this.phase = 'finishing';
      this.watch(15000);
      await runTransformTurn(route, frame, this.frames, signal);
      return this.finish();
    }
    if (
      frame.type === 'speak' &&
      route.kind === 'audio' &&
      (this.phase === 'output' || (duplex && this.phase === 'waiting' && !this.spoken))
    ) {
      this.phase = 'speaking';
      this.spoken = true;
      this.watch(15000);
      await runSpeakTurn({
        access: this.access,
        request,
        route,
        rawText: frame.text,
        duplexCall: duplex,
        ...(this.duplex ? { duplexSession: this.duplex } : {}),
        media: this.media(route),
        frames: this.frames,
        signal,
      });
      return this.done();
    }
    if (duplex && frame.type === 'interrupt' && this.spoken) {
      if (frame.playedSamples * 2 > this.frames.outputBytes) throw new VoiceFault('format');
      this.duplex?.interrupt(frame.playedSamples);
      if (this.phase === 'speaking') return this.done();
      if (this.phase === 'waiting') return;
    }
    if (duplex && frame.type === 'turn' && this.phase === 'waiting') {
      if (this.turns.has(frame.turnId)) throw new VoiceFault('permission');
      this.access.claim(frame.operationId, this.lifetime.signal);
      return this.start({ ...request, turnId: frame.turnId, operationId: frame.operationId });
    }
    throw new VoiceFault('format');
  }
}
