import type { VoiceControlFrame, VoiceOpen } from '@atd/agent-contracts';
import type { VoiceAccess, VoiceRoute } from './access.js';
import { UtteranceFault, VoiceFault } from './faults.js';
import type { VoiceFrames } from './frames.js';
import { speak } from './providers/index.js';
import type { AudioRoute, DuplexSession, Input, Media } from './providers/protocol.js';

export type TextRoute = Extract<VoiceRoute, { kind: 'text' }>;
export type TransformFrame = Extract<VoiceControlFrame, { type: 'transform' }>;

export interface FinishInputTurnParams {
  input: Input;
  access: VoiceAccess;
  request: VoiceOpen;
  route: AudioRoute;
  frames: VoiceFrames;
  bytes: number;
  tokens: () => number;
  fileMs: () => number;
  signal: AbortSignal;
  verify: () => Promise<void>;
}

/** Completes one audio input turn, applies vocabulary corrections, and sends the `final` frame. */
export async function finishInputTurn(params: FinishInputTurnParams): Promise<'output' | 'finish'> {
  const { input, access, request, route, frames, bytes, signal, verify } = params;
  if (bytes !== frames.inputBytes || !bytes) throw new VoiceFault('format');
  const transcript = (await input.finish()).trim();
  signal.throwIfAborted();
  if (!transcript) throw new VoiceFault('empty');
  if (transcript.length > 16384) throw new VoiceFault('invalidResponse');
  const corrected = await access.vocabulary.correct(transcript);
  signal.throwIfAborted();
  const audioMs =
    route.profile.format === 'wav' ? params.fileMs() : Math.round((bytes * 500) / route.rate);
  if (request.purpose === 'trial' && request.direction === 'input') await verify();
  frames.send({
    type: 'final',
    ...corrected,
    bytes,
    usage: { tokens: params.tokens(), audioMs },
  });
  return request.purpose === 'trial' && request.direction === 'duplex' ? 'output' : 'finish';
}

/** Runs one text rewrite or translation transform over a voice session. */
export async function runTransformTurn(
  route: TextRoute,
  frame: TransformFrame,
  frames: VoiceFrames,
  signal: AbortSignal,
): Promise<void> {
  const { text, tokens } = await route.transform(frame, signal);
  signal.throwIfAborted();
  frames.send({
    type: 'final',
    bytes: 0,
    text,
    original: frame.text,
    usage: { tokens, audioMs: 0 },
  });
}

export interface SpeakTurnParams {
  access: VoiceAccess;
  request: VoiceOpen;
  route: AudioRoute;
  rawText: string;
  duplexCall: boolean;
  duplexSession?: DuplexSession;
  media: Media;
  frames: VoiceFrames;
  signal: AbortSignal;
}

/** Synthesizes and drains one spoken output or duplex brief utterance. */
export async function runSpeakTurn(params: SpeakTurnParams): Promise<void> {
  const { access, request, route, rawText, duplexCall, duplexSession, media, frames, signal } =
    params;
  const text =
    request.purpose === 'trial'
      ? await access.trialSample(route.connection.provider, route.profile.capability)
      : rawText.trim();
  signal.throwIfAborted();
  if (!text || (duplexCall && text.length > 512)) throw new VoiceFault('format');
  try {
    if (duplexSession) await duplexSession.speak(media, text);
    else await speak(media, text);
    await frames.drain();
    signal.throwIfAborted();
    if (!frames.outputBytes) throw new UtteranceFault('empty');
  } catch (error) {
    if (!duplexCall || signal.aborted || !(error instanceof UtteranceFault)) throw error;
    // The task result is still visible. Stop this output, retaining the ordered done
    // barrier even when interrupt and turn are already queued by the native player.
    frames.send({ type: 'audioFault', code: error.reason });
  }
}
