import OpenAI from 'openai';
import { VoiceFault, responseFault } from '../faults.js';
import { checkWave, checkMp3 } from './audio-file.js';
import { languageHint, type Media, type Input } from './protocol.js';

// Bound the wait for response headers separately from the media stall watchdog. Preserve
// cancellation of the body after fetch() resolves, including for requests made by an SDK.
export async function voiceFetch(
  media: Media,
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
) {
  const request = new Request(input, init);
  if (new URL(request.url).origin !== new URL(media.route.url).origin)
    throw new VoiceFault('permission');
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new VoiceFault('timeout')), 10000);
  try {
    return await fetch(request, {
      signal: AbortSignal.any([media.signal, request.signal, timeout.signal]),
      redirect: 'error',
    });
  } finally {
    clearTimeout(timer);
  }
}

export function official(media: Media) {
  return new OpenAI({
    apiKey: media.route.secret,
    baseURL: media.route.url,
    adminAPIKey: null,
    organization: null,
    project: null,
    webhookSecret: null,
    logLevel: 'off',
    maxRetries: 0,
    timeout: 15000,
    fetchOptions: { redirect: 'error' },
    fetch: async (input, options) => {
      const response = await voiceFetch(media, input, options);
      const data = await read(response, 256 * 1024);
      return new Response(new Uint8Array(data), {
        headers: { 'content-type': 'application/json' },
      });
    },
  });
}

// Use only bounded machine codes to distinguish regional and credit failures from HTTP status.
async function httpFault(response: Response) {
  const { status, body } = response;
  if (body && response.headers.get('content-type')?.includes('json')) {
    try {
      const data = await readBody(body, 16384);
      return responseFault(status, data.toString('utf8'));
    } catch {
      // A proxy error page cannot override the status or escape through diagnostics.
    }
  } else await body?.cancel();
  return responseFault(status, '');
}

async function read(response: Response, limit: number) {
  if (!response.ok) throw await httpFault(response);
  if (!response.body) throw new VoiceFault('invalidResponse');
  return readBody(response.body, limit);
}

async function readBody(body: NonNullable<Response['body']>, limit: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > limit) throw new VoiceFault('invalidResponse');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function fileInput(media: Media, limitMs: number): Input {
  const { route, signal } = media;
  const chunks: Buffer[] = [];
  return {
    push: (chunk) => chunks.push(chunk),
    finish: async () => {
      const data = Buffer.concat(chunks);
      chunks.length = 0;
      media.usage(0, checkWave(data, { rate: route.rate, limitMs }));
      const file = new File([new Uint8Array(data)], 'voice.wav', { type: 'audio/wav' });
      if (route.connection.provider === 'openai') {
        const hint = languageHint(route.language)?.split('-')[0];
        const result = await official(media).audio.transcriptions.create(
          {
            model: route.profile.model,
            file,
            response_format: 'json',
            ...(hint ? { languages: [hint] } : {}),
            ...(route.terms.length ? { keywords: route.terms } : {}),
          },
          { signal },
        );
        if (typeof result.text !== 'string') throw new VoiceFault('invalidResponse');
        if (result.usage?.type === 'tokens') media.usage(result.usage.total_tokens);
        return result.text;
      }
      const body = new FormData();
      body.set('file', file);
      body.set('model', route.profile.model);
      const response = await voiceFetch(media, new URL('audio/transcriptions', route.url), {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + route.secret },
        body,
      });
      const dataJSON = await read(response, 256 * 1024);
      const result: unknown = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(dataJSON));
      if (
        !result ||
        typeof result !== 'object' ||
        !('text' in result) ||
        typeof result.text !== 'string' ||
        'error' in result
      )
        throw new VoiceFault('invalidResponse');
      return result.text;
    },
  };
}

export async function httpSpeech(media: Media, text: string) {
  const {
    route: { profile, secret, url, connection },
  } = media;
  const eleven = connection.provider === 'elevenlabs';
  const target = eleven
    ? 'text-to-speech/' + profile.voice + '/stream?output_format=pcm_24000'
    : 'audio/speech';
  const response = await voiceFetch(media, new URL(target, url), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(eleven ? { 'xi-api-key': secret } : { Authorization: 'Bearer ' + secret }),
    },
    body: JSON.stringify(
      eleven
        ? { model_id: profile.model, text }
        : {
            model: profile.model,
            input: text,
            voice: profile.voice,
            response_format: profile.format,
          },
    ),
  });
  if (!response.ok) throw await httpFault(response);
  if (!response.body) throw new VoiceFault('invalidResponse');
  const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (
    !type ||
    (type !== 'application/octet-stream' &&
      !(
        eleven
          ? ['audio/pcm', 'audio/x-pcm', 'audio/l16', 'audio/raw']
          : profile.format === 'wav'
            ? ['audio/wav', 'audio/wave', 'audio/x-wav', 'audio/vnd.wave']
            : ['audio/mpeg', 'audio/mp3']
      ).includes(type))
  ) {
    await response.body.cancel();
    throw new VoiceFault('format');
  }
  if (eleven) {
    let tail = Buffer.alloc(0);
    for await (const chunk of response.body) {
      const data = Buffer.concat([tail, chunk]);
      const end = data.length - (data.length % 2);
      if (end) media.audio(data.subarray(0, end));
      tail = data.subarray(end);
    }
    if (tail.length) throw new VoiceFault('format');
    return;
  }
  const audio = await read(response, 16 * 1024 * 1024);
  if (profile.format === 'wav') media.usage(0, checkWave(audio));
  else if (profile.format === 'mp3') checkMp3(audio);
  else throw new VoiceFault('format');
  media.audio(audio);
}
