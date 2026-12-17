import type {
  VoiceConnection,
  VoiceProviderDescription,
  VoiceCapability,
  VoiceProvider,
} from '@atd/agent-contracts';

type Description = VoiceProviderDescription['profiles'][number];
export const orpheusEnglish = 'canopylabs/orpheus-v1-english';
function profile(
  capability: VoiceCapability,
  model: string,
  rate: number,
  voices: string[] = [],
  vocabulary = false,
): Description {
  return {
    id: capability,
    capability,
    model,
    format: capability === 'fileSTT' || !rate ? 'wav' : 'pcm16',
    rate,
    voices,
    ...(voices[0] ? { voice: voices[0] } : {}),
    vocabulary,
    languages: model.startsWith('aura-') || model.endsWith('-english') ? ['en'] : ['zh', 'en'],
  };
}

const realtime = 'gpt-realtime-2.1-mini';
const openaiVoices = ['marin', 'cedar', 'coral', 'alloy'];
export const geminiTranscribe = 'gemini-transcribe-live-1';
export const geminiLive = 'gemini-4-live';
const geminiVoices = ['Kore', 'Puck', 'Zephyr', 'Charon'];
export const providers: VoiceProviderDescription[] = [
  {
    provider: 'openai',
    profiles: [
      profile('liveSTT', 'gpt-live-transcribe', 24000, [], true),
      profile('fileSTT', 'gpt-transcribe', 16000, [], true),
      profile('generatedSpeech', realtime, 24000, openaiVoices),
      profile('duplex', realtime, 24000, openaiVoices),
    ],
  },
  {
    provider: 'bailian',
    profiles: [
      profile('liveSTT', 'qwen-audio-3.1-asr-flash-streaming', 16000),
      profile('tts', 'cosyvoice-v3-flash', 24000, ['longjielidou_v3', 'longshanshan_v3']),
    ],
  },
  {
    provider: 'compatible',
    profiles: [
      profile('fileSTT', 'whisper-large-v3-turbo', 16000),
      profile('tts', orpheusEnglish, 0, ['hannah']),
    ],
  },
  {
    provider: 'gemini',
    profiles: [
      profile('liveSTT', geminiTranscribe, 16000, [], true),
      profile('tts', 'gemini-3.8-flash-tts', 24000, geminiVoices),
      profile('duplex', geminiTranscribe + '/' + geminiLive, 16000, geminiVoices),
    ],
  },
  {
    provider: 'deepgram',
    profiles: [
      profile('liveSTT', 'nova-3', 16000, [], true),
      profile('tts', 'aura-2-thalia-en', 24000, ['thalia']),
    ],
  },
  {
    provider: 'elevenlabs',
    profiles: [
      profile('liveSTT', 'scribe_v3_live', 16000),
      profile('tts', 'eleven_flash_v2_5', 24000, ['JBFqnCBsd6RMkjVDRZzb', 'EXAVITQu4vr4xnSDxMaL']),
    ],
  },
];
export function describe(provider: VoiceProvider, capability: VoiceCapability) {
  const result = providers
    .find((p) => p.provider === provider)
    ?.profiles.find((p) => p.capability === capability);
  if (!result) throw new TypeError('Unsupported voice capability.');
  return result;
}

export function baseURL({ provider, endpoint }: Pick<VoiceConnection, 'provider' | 'endpoint'>) {
  if (endpoint.kind === 'official') {
    if (provider === 'openai') return 'https://api.openai.com/v1/';
    if (provider === 'gemini') return 'https://generativelanguage.googleapis.com/';
    if (provider === 'elevenlabs') return 'https://api.elevenlabs.io/v1/';
  } else if (endpoint.kind === provider) {
    if (endpoint.kind === 'deepgram')
      return endpoint.region === 'eu'
        ? 'https://api.eu.deepgram.com/'
        : 'https://api.deepgram.com/';
    if (
      endpoint.kind === 'bailian' &&
      /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/.test(endpoint.workspace)
    ) {
      const region = endpoint.region === 'beijing' ? 'cn-beijing' : 'ap-southeast-1';
      return (
        'https://' + endpoint.workspace + '.' + region + '.maas.aliyuncs.com/api-ws/v1/inference'
      );
    }
    if (endpoint.kind === 'compatible') {
      const { baseUrl } = endpoint;
      if (URL.canParse(baseUrl) && /^https:\/\/[^/]/i.test(baseUrl) && !/[?#@\\\s]/.test(baseUrl)) {
        const url = new URL(baseUrl);
        // The user supplies the version root, including any gateway prefix (e.g. /openai/v1).
        if (
          /\/v\d[\w.-]*(?:\/|$)/i.test(url.pathname) &&
          !/\/audio\/(?:speech|transcriptions)\/*$/i.test(url.pathname) &&
          !url.username &&
          !url.password
        )
          return url.href.replace(/\/+$/, '') + '/';
      }
    }
  }
  throw new TypeError('Invalid voice endpoint.');
}

export function validateProfiles(
  connection: Pick<VoiceConnection, 'provider' | 'endpoint' | 'profiles'>,
) {
  baseURL(connection);
  const { provider, profiles } = connection;
  if (new Set(profiles.map((p) => p.capability)).size !== profiles.length)
    throw new TypeError('Duplicate voice capability.');
  for (const p of profiles) {
    const known = describe(provider, p.capability);
    if (p.id !== p.capability || !!known.voice !== !!p.voice)
      throw new TypeError('Invalid voice profile.');
    if (provider === 'compatible') {
      if (p.format === 'pcm16' || (p.capability === 'fileSTT' && p.format !== 'wav'))
        throw new TypeError('Invalid audio format.');
      continue;
    }
    if (p.model !== known.model || p.format !== known.format)
      throw new TypeError('Unsupported voice model.');
    if (
      p.voice &&
      !(provider === 'elevenlabs'
        ? /^[a-zA-Z0-9]{20}$/.test(p.voice)
        : known.voices.includes(p.voice))
    )
      throw new TypeError('Unsupported voice.');
  }
}
