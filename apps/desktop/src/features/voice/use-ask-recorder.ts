import { useEffect, useEffectEvent, useSyncExternalStore } from 'react';
import type {
  VoiceBridge,
  VoiceControl,
  VoiceEvent,
  VoicePhase,
} from '../../client/voice-contract';
import { messageOf } from '../../lib/errors';
import i18n from '../../i18n';
import { type Destination, type Turn, finalTurn } from './spoken-turn';
import { VoiceChannel } from './channel';

export interface AskRecorderState {
  readonly phase: VoicePhase | null;
  readonly level: number;
  readonly seconds: number;
}

interface AskRecorderHandlers {
  onText: (value: string) => void;
  onError: (error: string) => void;
  onFinish: (turn: Turn, original: string, review: boolean) => void;
}

/**
 * One-shot `panelAsk` capture controller started synchronously by `VoiceHost` on explicit user
 * activation (outside React render/effects, so StrictMode mount replays never collide with
 * `VoiceCoordinator`'s single-session lock).
 */
export class AskRecorder {
  private channel: VoiceChannel | null = null;
  private state: AskRecorderState = { phase: 'preparing', level: 0, seconds: 0 };
  private listeners = new Set<() => void>();
  private handlers: AskRecorderHandlers | null = null;
  private bufferedText: string | null = null;
  private bufferedError: string | null = null;
  private bufferedFinish: { turn: Turn; original: string; review: boolean } | null = null;

  constructor(bridge: VoiceBridge, target: Destination) {
    const channel = new VoiceChannel(
      bridge,
      (event) => this.receive(channel, event),
      (error) => this.stop(channel, error),
    );
    this.channel = channel;
    void channel.start({
      kind: 'panelAsk',
      ...(target.taskId ? { taskId: target.taskId } : {}),
      ...(target.expectedRunId ? { expectedRunId: target.expectedRunId } : {}),
    });
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  snapshot = (): AskRecorderState => this.state;

  attach(handlers: AskRecorderHandlers): () => void {
    this.handlers = handlers;
    if (this.bufferedText !== null) {
      const text = this.bufferedText;
      this.bufferedText = null;
      handlers.onText(text);
    }
    if (this.bufferedError !== null) {
      const error = this.bufferedError;
      this.bufferedError = null;
      handlers.onError(error);
    }
    if (this.bufferedFinish !== null) {
      const { turn, original, review } = this.bufferedFinish;
      this.bufferedFinish = null;
      handlers.onFinish(turn, original, review);
    }
    return () => {
      if (this.handlers === handlers) this.handlers = null;
    };
  }

  control(action: VoiceControl): void {
    this.channel?.control(action);
  }

  finish(): void {
    if (!this.channel) return;
    this.update({ phase: 'finalizing' });
    this.channel.control('finish');
  }

  close(action: 'cancel' | 'delivered' = 'cancel'): void {
    const channel = this.channel;
    this.channel = null;
    channel?.close(action);
    this.update({ phase: null });
  }

  private update(patch: Partial<AskRecorderState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private stop(channel: VoiceChannel, error?: unknown): void {
    if (this.channel !== channel) return;
    this.channel = null;
    this.update({ phase: null });
    if (error) {
      const message = messageOf(error);
      if (this.handlers) this.handlers.onError(message);
      else this.bufferedError = message;
    }
  }

  private receive(channel: VoiceChannel, event: VoiceEvent): void {
    if (this.channel !== channel) return;
    switch (event.kind) {
      case 'phase':
        this.update({
          phase: event.phase,
          ...(event.capturedSeconds !== undefined ? { seconds: event.capturedSeconds } : {}),
        });
        return;
      case 'level':
        this.update({
          level: event.level,
          ...(event.capturedSeconds !== undefined ? { seconds: event.capturedSeconds } : {}),
        });
        return;
      case 'preview':
        this.update({
          phase: event.phase,
          ...(event.capturedSeconds !== undefined ? { seconds: event.capturedSeconds } : {}),
        });
        if (this.handlers) this.handlers.onText(event.text);
        else this.bufferedText = event.text;
        return;
      case 'error':
        this.stop(channel, event.text || i18n.t('voice:failed'));
        return;
      case 'closed':
        this.stop(channel);
        return;
      case 'final': {
        if (event.capturedSeconds !== undefined) this.update({ seconds: event.capturedSeconds });
        const source = finalTurn(event);
        if (!source) return;
        channel.close('delivered');
        this.stop(channel);
        const original = event.original ?? source.text;
        if (this.handlers) this.handlers.onFinish(source, original, event.review);
        else this.bufferedFinish = { turn: source, original, review: event.review };
        return;
      }
      case 'playback':
      case 'action':
      case 'frame':
        return;
    }
  }
}

export function useAskRecorder(
  recorder: AskRecorder,
  onText: (value: string) => void,
  onError: (error: string) => void,
  onFinish: (turn: Turn, original: string, review: boolean) => void,
) {
  const { phase, level, seconds } = useSyncExternalStore(recorder.subscribe, recorder.snapshot);
  const handleText = useEffectEvent(onText);
  const handleError = useEffectEvent(onError);
  const handleFinish = useEffectEvent(onFinish);
  useEffect(
    () =>
      recorder.attach({
        onText: (value) => handleText(value),
        onError: (error) => handleError(error),
        onFinish: (turn, original, review) => handleFinish(turn, original, review),
      }),
    [recorder],
  );
  return { phase, level, seconds };
}
