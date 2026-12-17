import type { VoiceRoute } from '../access.js';
import { VoiceFault } from '../faults.js';

export type AudioRoute = Extract<VoiceRoute, { kind: 'audio' }>;
export interface Media {
  route: AudioRoute;
  signal: AbortSignal;
  preview: (text: string) => void;
  audio: (chunk: Buffer) => void;
  drain: () => Promise<void>;
  usage: (tokens: number, fileMs?: number) => void;
  fail: (reason: unknown) => void;
}
export interface Input {
  push: (audio: Buffer) => void;
  finish: () => Promise<string>;
}
export interface DuplexSession {
  begin: (turn: Media, limitMs: number) => Promise<Input>;
  speak: (turn: Media, text: string) => Promise<void>;
  interrupt: (playedSamples: number) => void;
  clear: () => void;
}

/** A provider can fail while establishing the stream or between any two client frames. */
export function exchange(media: Media, close?: () => void) {
  const ready = Promise.withResolvers<void>();
  const completed = Promise.withResolvers<string>();
  const stop = () => {
    close?.();
    const cancelled = new VoiceFault('cancelled');
    ready.reject(cancelled);
    completed.reject(cancelled);
  };
  // Input may be cancelled before the owner ever awaits finish().
  void completed.promise.catch(() => {});
  void ready.promise.catch(() => {});
  media.signal.addEventListener('abort', stop, { once: true });
  if (media.signal.aborted) stop();
  return { ready, completed };
}

export function guarded<T>(media: Media, handler: (message: T) => void) {
  return (message: T) => {
    if (media.signal.aborted) return;
    try {
      handler(message);
    } catch (error) {
      media.fail(error);
    }
  };
}

export function pcm(value: string) {
  if (!value || value.length > 512 * 1024 || !/^[\dA-Za-z+/]+={0,2}$/.test(value))
    throw new VoiceFault('invalidResponse');
  const data = Buffer.from(value, 'base64');
  if (!data.length || data.length % 2 || data.toString('base64') !== value)
    throw new VoiceFault('format');
  return data;
}
export function languageHint(language: string) {
  if (language === 'auto' || language === 'system') return undefined;
  return language;
}
