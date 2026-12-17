import type {
  VoiceProfile,
  VoiceProvider,
  VoiceEndpoint,
  VoiceProviderDescription,
} from '@atd/agent-contracts';

export function endpointFor(provider: VoiceProvider): VoiceEndpoint {
  if (provider === 'compatible') return { kind: provider, baseUrl: '' };
  if (provider === 'deepgram') return { kind: provider, region: 'us' };
  if (provider === 'bailian') return { kind: provider, region: 'beijing', workspace: '' };
  return { kind: 'official' };
}
function profileOf({ id, capability, model, format, voice }: VoiceProfile): VoiceProfile {
  return { id, capability, model, format, ...(voice ? { voice } : {}) };
}

export function profileDrafts(
  catalog: VoiceProviderDescription[],
  provider: VoiceProvider,
  saved?: VoiceProfile[],
) {
  const descriptions = catalog.find((entry) => entry.provider === provider)?.profiles ?? [];
  return descriptions.map((description) => {
    const existing = saved?.find((item) => item.capability === description.capability);
    return {
      description,
      enabled: !saved || Boolean(existing),
      profile: existing ?? profileOf(description),
    };
  });
}

export type ProfileDraft = ReturnType<typeof profileDrafts>[number];

export function enabledProfiles(drafts: ProfileDraft[]) {
  return drafts.filter((draft) => draft.enabled).map((draft) => draft.profile);
}
