import { useState } from 'react';
import { useMutation, useMutationState } from '@tanstack/react-query';
import { Value } from 'typebox/value';
import { PatchVoiceSettingsSchema, type VoiceSettings } from '@atd/agent-contracts';
import { queryClient } from '../../../lib/query-client';
import { showSettingsSnapshot } from '../../settings/use-settings';

type Patch = Partial<VoiceSettings>;
const mutationKey = ['settings', 'voice'] as const;

/** Each response replaces the full snapshot. Serialize writes, but only mark edited fields busy. */
export function useVoiceChanges() {
  const [failure, setFailure] = useState<Patch | null>(null);
  const { mutate } = useMutation(
    {
      mutationKey,
      scope: { id: 'settings.voice' },
      mutationFn: (patch: Patch) => {
        const save = window.desktop?.settings.setVoice;
        if (!save) throw new Error('Voice settings unavailable');
        return save(patch);
      },
      onSuccess: showSettingsSnapshot,
      onError: (_, patch) => setFailure(patch),
      meta: { errorToast: false },
    },
    queryClient,
  );
  const pending = useMutationState(
    {
      filters: { mutationKey, status: 'pending' },
      select: ({ state: { variables } }) =>
        Value.Check(PatchVoiceSettingsSchema, variables) ? variables : undefined,
    },
    queryClient,
  );
  const saving = pending.reduce<Patch>((fields, patch) => ({ ...fields, ...patch }), {});

  function change(patch: Patch) {
    setFailure(null);
    mutate(patch);
  }

  return { change, saving, failure };
}
