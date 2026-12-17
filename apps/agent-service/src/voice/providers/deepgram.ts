import https from 'node:https';
import { DeepgramClient } from '@deepgram/sdk';
import { VoiceFault } from '../faults.js';
import { exchange, guarded, type Media, type Input } from './protocol.js';

function client(media: Media) {
  return new DeepgramClient({
    apiKey: media.route.secret,
    baseUrl: media.route.url.replace('https:', 'wss:'),
    agent: https.globalAgent,
    reconnect: false,
    maxRetries: 0,
  });
}
function options(media: Media) {
  return {
    Authorization: 'Token ' + media.route.secret,
    model: media.route.profile.model,
    encoding: 'linear16',
    mip_opt_out: true,
    reconnectAttempts: 0,
    connectionTimeoutInSeconds: 10,
    abortSignal: media.signal,
  };
}

export async function deepgramInput(media: Media): Promise<Input> {
  const socket = await client(media).listen.v1.connect({
    ...options(media),
    sample_rate: 16000,
    channels: 1,
    interim_results: 'true',
    language: 'multi',
    language_hint: ['en', 'zh'],
    keyterm: media.route.terms.length ? media.route.terms : undefined,
  });
  const { completed } = exchange(media, () => socket.close());
  const segments = new Map<number, { text: string; end: number }>();
  let closing = false,
    interim = false,
    metadata = false;
  function transcript() {
    return [...segments.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, part]) => part.text)
      .join(' ');
  }
  socket.on(
    'message',
    guarded(media, (event) => {
      if (event.type === 'Metadata') {
        if (interim) throw new VoiceFault('partial');
        metadata = closing;
        return;
      }
      if (event.type === 'Error') return media.fail({ code: event.code ?? event.variant });
      if (event.type === 'SpeechStarted' || event.type === 'UtteranceEnd') return;
      if (event.type !== 'Results') throw new VoiceFault('invalidResponse');
      if (metadata) throw new VoiceFault('invalidResponse');
      const text = event.channel.alternatives[0]?.transcript;
      if (
        typeof text !== 'string' ||
        typeof event.is_final !== 'boolean' ||
        !Number.isFinite(event.start) ||
        !Number.isFinite(event.duration) ||
        event.start < 0 ||
        event.duration < 0
      )
        throw new VoiceFault('invalidResponse');
      interim = !event.is_final && !!text.trim();
      if (event.is_final) {
        // Compare integer sample intervals. Floating-point seconds can overlap at a shared edge.
        const begin = Math.round(event.start * 16000);
        const end = Math.round((event.start + event.duration) * 16000);
        for (const [start, part] of segments)
          if (start < end && part.end > begin) segments.delete(start);
        if (text) segments.set(begin, { text, end });
      }
      media.preview((transcript() + (event.is_final ? '' : ' ' + text)).trim());
    }),
  );
  socket.on('error', media.fail);
  socket.on('close', (event) => {
    // The SDK may notify close just before its more specific HTTP handshake failure.
    queueMicrotask(() => {
      if (media.signal.aborted) return;
      if (metadata && event.code === 1000) completed.resolve(transcript());
      else media.fail(new VoiceFault(closing || segments.size ? 'partial' : 'network'));
    });
  });
  media.signal.throwIfAborted();
  await socket.connect().waitForOpen();
  return {
    push(data) {
      if (socket.socket.bufferedAmount > 64000) throw new VoiceFault('busy');
      socket.sendMedia(data);
    },
    finish() {
      closing = true;
      socket.sendCloseStream({ type: 'CloseStream' });
      return completed.promise;
    },
  };
}
export async function deepgramSpeech(media: Media, text: string) {
  const socket = await client(media).speak.v1.connect({ ...options(media), sample_rate: '24000' });
  // The iterator owns errors and close. Its return() also emits a synchronous local close,
  // which must not turn a successful Flushed into a partial failure.
  exchange(media, () => socket.close());
  media.signal.throwIfAborted();
  await socket.connect().waitForOpen();
  const messages = socket[Symbol.asyncIterator]();
  socket.sendText({ type: 'Speak', text });
  socket.sendFlush({ type: 'Flush' });
  try {
    while (!media.signal.aborted) {
      const next = await messages.next();
      if (next.done) break;
      const data = next.value;
      if (data instanceof Blob) {
        if (data.size > 512 * 1024) throw new VoiceFault('invalidResponse');
        media.audio(Buffer.from(await data.arrayBuffer()));
      } else if (typeof data === 'object' && data.type === 'Flushed') {
        socket.sendClose({ type: 'Close' });
        return;
      } else if (typeof data === 'object' && data.type === 'Warning' && 'code' in data) {
        media.fail({ code: data.code });
        return;
      } else if (typeof data === 'string' || data.type !== 'Metadata')
        throw new VoiceFault('invalidResponse');
    }
  } finally {
    await messages.return?.();
  }
  throw new VoiceFault('partial');
}
