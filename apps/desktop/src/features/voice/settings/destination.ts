import type { VoiceConnection, VoiceProvider } from '@atd/agent-contracts';
export const providers: Record<VoiceProvider, string> = {
  openai: 'OpenAI',
  bailian: 'Bailian',
  deepgram: 'Deepgram',
  elevenlabs: 'ElevenLabs',
  gemini: 'Gemini',
  compatible: 'OpenAI-compatible',
};

export function destination({ provider, endpoint }: VoiceConnection) {
  const name = providers[provider];
  switch (endpoint.kind) {
    case 'compatible':
      return endpoint.baseUrl;
    case 'official':
      return name;
    case 'bailian':
      return [name, endpoint.region, endpoint.workspace].join(' · ');
    case 'deepgram':
      return [name, endpoint.region].join(' · ');
  }
}
