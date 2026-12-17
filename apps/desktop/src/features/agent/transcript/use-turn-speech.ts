import { useEffect, useSyncExternalStore } from 'react';
import type { SpeechBridge } from '../../../client/contract';

/**
 * The turn whose answer the shell reads aloud. The shell reads one text at a time, so this is one
 * value for the whole transcript: starting another turn replaces it, and the shell's `speaking`
 * turning false (finished, stopped or failed) clears it.
 */
let reading: string | null = null;
const listeners = new Set<() => void>();
let following: SpeechBridge | null = null;
// A pending cloud consent or playback request rejects on stop or replacement.
// An old rejection cannot clear another turn's control or raise a cancellation toast.
let generation = 0;
let starting = false;

function setReading(next: string | null) {
  reading = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Follows the shell's state once per bridge; a page lives with one bridge. */
function follow(speech: SpeechBridge) {
  if (following === speech) return;
  following = speech;
  speech.onState((speaking) => {
    if (!speaking && !starting) setReading(null);
  });
}

/**
 * Read aloud for one turn's answer: `reading` while the shell reads this turn, and `toggle` to
 * start (replacing any other turn) or stop. Null without the shell's speech or a text to read.
 */
export function useTurnSpeech(turnId: string, text: string) {
  const speech = window.desktop?.speech;
  const active = useSyncExternalStore(subscribe, () => reading === turnId);
  useEffect(() => {
    if (speech) follow(speech);
  }, [speech]);
  if (!speech || !text.trim()) return null;
  return {
    reading: active,
    async toggle(options?: Parameters<SpeechBridge['speak']>[1]) {
      const request = ++generation;
      if (reading === turnId) {
        starting = false;
        setReading(null);
        await speech.stop();
        return;
      }
      setReading(turnId);
      starting = true;
      try {
        if (options) await speech.speak(text, options);
        else await speech.speak(text);
      } catch (error) {
        if (request === generation) {
          setReading(null);
          throw error;
        }
      } finally {
        if (request === generation) starting = false;
      }
    },
  };
}
