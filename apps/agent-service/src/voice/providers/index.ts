import { orpheusEnglish } from '../catalog.js';
import { UtteranceFault, VoiceFault } from '../faults.js';
import { bailianInput, bailianSpeech } from './bailian.js';
import { deepgramInput, deepgramSpeech } from './deepgram.js';
import { elevenInput } from './elevenlabs.js';
import { geminiInput, geminiSpeech } from './gemini.js';
import { fileInput, httpSpeech } from './http.js';
import { openaiInput, openaiSpeech, openRealtime } from './openai.js';
import type { DuplexSession, Input, Media } from './protocol.js';

function scopedMedia(media: Media, controller: AbortController): Media {
  const signal = AbortSignal.any([media.signal, controller.signal]);
  return {
    ...media,
    signal,
    fail: (error) => {
      if (!signal.aborted) media.fail(error);
    },
  };
}

export async function openInput(media: Media, limitMs: number): Promise<Input> {
  const controller = new AbortController();
  let input: Input;
  try {
    input = await connectInput(scopedMedia(media, controller), limitMs);
  } catch (error) {
    controller.abort();
    // Some SDKs report cancelled handshakes as unexpected network closures.
    media.signal.throwIfAborted();
    throw error;
  }
  return {
    push: input.push,
    async finish() {
      try {
        return await input.finish();
      } catch (error) {
        media.signal.throwIfAborted();
        throw error;
      } finally {
        // Ignore a normal upstream close while the shell's final text is being corrected.
        controller.abort();
      }
    },
  };
}

async function connectInput(media: Media, limitMs: number): Promise<Input> {
  media.signal.throwIfAborted();
  if (media.route.profile.capability === 'fileSTT') return fileInput(media, limitMs);
  switch (media.route.connection.provider) {
    case 'openai':
      return openaiInput(media);
    case 'bailian':
      return bailianInput(media);
    case 'gemini':
      return geminiInput(media);
    case 'deepgram':
      return deepgramInput(media);
    case 'elevenlabs':
      return elevenInput(media);
    case 'compatible':
      throw new VoiceFault('unsupported');
  }
}

const synthesis = {
  openai: openaiSpeech,
  bailian: bailianSpeech,
  gemini: geminiSpeech,
  deepgram: deepgramSpeech,
  elevenlabs: httpSpeech,
  compatible: httpSpeech,
};

async function utterance(media: Media, text: string) {
  media.signal.throwIfAborted();
  const controller = new AbortController();
  const part = scopedMedia(media, controller);
  let received = false;
  try {
    await synthesis[media.route.connection.provider](
      {
        ...part,
        audio: (chunk) => {
          if (part.signal.aborted) return;
          received = true;
          media.audio(chunk);
        },
      },
      text,
    );
  } catch (error) {
    media.signal.throwIfAborted();
    throw error;
  } finally {
    controller.abort();
  }
  media.signal.throwIfAborted();
  if (!received) throw new UtteranceFault('empty');
  await media.drain();
}

export async function speak(media: Media, text: string) {
  const provider = media.route.connection.provider;
  // English-only voices cannot read other scripts. Check the whole text before sending
  // the first billable phrase, without guessing a language for Latin names or punctuation.
  if (
    (provider === 'deepgram' ||
      (provider === 'compatible' && media.route.profile.model === orpheusEnglish)) &&
    /(?=\p{Letter})\P{Script=Latin}/u.test(text)
  )
    throw new VoiceFault('unsupported');
  if (media.route.profile.capability === 'duplex' && provider === 'gemini')
    return utterance(media, text);
  if (provider === 'compatible') {
    // Encoded files cannot be concatenated into one audio stream.
    if (text.length > 4096) throw new VoiceFault('unsupported');
    return utterance(media, text);
  }
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  for (const { segment } of segmenter.segment(text)) {
    const points = Array.from(segment);
    for (let start = 0; start < points.length; start += 500) {
      const phrase = points
        .slice(start, start + 500)
        .join('')
        .trim();
      if (phrase) await utterance(media, phrase);
    }
  }
}

export async function openDuplex(media: Media, lifetime: AbortSignal): Promise<DuplexSession> {
  const provider = media.route.connection.provider;
  if (provider === 'openai') {
    const realtime = await openRealtime(media, lifetime);
    return {
      begin: async (turn) => realtime.begin(turn),
      speak: (turn, text) => realtime.speak(turn, text),
      interrupt: (playedSamples) => realtime.interrupt(playedSamples),
      clear: () => realtime.clear(),
    };
  }
  if (provider === 'gemini') {
    return {
      begin: (turn, limitMs) => openInput(turn, limitMs),
      speak: (turn, text) => speak(turn, text),
      interrupt: () => {},
      clear: () => {},
    };
  }
  throw new VoiceFault('unsupported');
}
