import { useMemo } from 'react';
import { mutationOptions, useMutation, useQuery } from '@tanstack/react-query';
import {
  parse,
  PluginConsentPendingResponseSchema,
  PluginPermissionsOverviewSchema,
  type CapabilityConsentDecision,
  type CapabilityModuleId,
  type CapabilityPendingRequest,
  type PluginDetail,
  type PluginPermissionsOverview,
} from '@atd/agent-contracts';
import { bridgeKeys, wireServiceBridge } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import { serviceApi, SWITCH_KEY } from './extension-writes';
import { asPluginDetail } from './plugin-rows';
import { serviceListKeys } from './use-service';

/**
 * Consent reads and writes over the service bridge (agent-contracts plugin-consent-ui.ts). The
 * reads sit under `bridgeKeys.pluginConsents`, which a consent change (the service's
 * `pluginConsents` event) and every list reload refresh; each write shows the overview it answers
 * at once. Answers are checked against the contract before a page reads them.
 */

export const consentKeys = {
  pending: [...bridgeKeys.pluginConsents, 'pending'],
  permissions: (id: string) => [...bridgeKeys.pluginConsents, 'plugin', id],
};

export function asPermissionsOverview(value: unknown): PluginPermissionsOverview {
  return parse(PluginPermissionsOverviewSchema, value);
}

const show = (overview: PluginPermissionsOverview) => {
  queryClient.setQueryData(consentKeys.permissions(overview.pluginId), overview);
  return overview;
};

/** The plugin's permissions as the service answers them now, for the consent dialog. */
export async function readPluginPermissions(id: string): Promise<PluginPermissionsOverview> {
  return show(asPermissionsOverview(await serviceApi().pluginPermissions(id)));
}

/** One installed plugin's permissions by tier with the user's answers; null until read. */
export function usePluginPermissions(id: string, enabled = true) {
  const bridge = window.desktop?.service;
  const { data, error, refetch } = useQuery(
    {
      queryKey: consentKeys.permissions(id),
      queryFn: async () => {
        if (!bridge) throw new Error('Open the desktop app to manage the service.');
        wireServiceBridge(bridge);
        return asPermissionsOverview(await bridge.pluginPermissions(id));
      },
      enabled: Boolean(bridge) && enabled,
      // The plugin page shows a failed read in place, with its retry.
      meta: { errorToast: false },
    },
    queryClient,
  );
  return { overview: data ?? null, failed: Boolean(error), retry: () => void refetch() };
}

/**
 * Every plugin call waiting for the user's answer, oldest first, while `enabled`, with when it was
 * read; null until the first read answers.
 */
export function usePendingConsents(
  enabled: boolean,
): { requests: CapabilityPendingRequest[]; readAt: number } | null {
  const bridge = window.desktop?.service;
  const { data, dataUpdatedAt } = useQuery(
    {
      queryKey: consentKeys.pending,
      queryFn: async () => {
        if (!bridge) throw new Error('Open the desktop app to manage the service.');
        wireServiceBridge(bridge);
        const answer = await bridge.pluginConsentsPending();
        return parse(PluginConsentPendingResponseSchema, answer).requests;
      },
      enabled: Boolean(bridge) && enabled,
      // A request also shows as a plugin notice and on its plugin's page; a failed read is quiet.
      meta: { errorToast: false },
    },
    queryClient,
  );
  return data ? { requests: data, readAt: dataUpdatedAt } : null;
}

const allow = mutationOptions({
  mutationKey: ['pluginConsent', 'allow'],
  mutationFn: async (input: {
    id: string;
    permissionsHash: string;
    modules: CapabilityModuleId[];
    resident?: boolean;
  }) => show(asPermissionsOverview(await serviceApi().allowPluginConsents(input))),
  // The dialog shows the failure in place and stays open.
  meta: { errorToast: false },
});
const revoke = mutationOptions({
  mutationKey: [SWITCH_KEY, 'pluginConsent'],
  mutationFn: async (input: { id: string; module: CapabilityModuleId }) =>
    show(asPermissionsOverview(await serviceApi().revokePluginConsent(input))),
});
const resident = mutationOptions({
  mutationKey: [SWITCH_KEY, 'pluginResident'],
  mutationFn: async ({ id, granted }: { id: string; granted: boolean }) =>
    show(asPermissionsOverview(await serviceApi().setPluginResident(id, granted))),
});
const accept = mutationOptions({
  mutationKey: ['pluginConsent', 'acceptReview'],
  mutationFn: async (input: { id: string; revision: string; permissionsHash: string }) =>
    asPluginDetail(await serviceApi().acceptPluginReview(input)),
  onSuccess: (detail: PluginDetail) => {
    queryClient.setQueryData(serviceListKeys.plugin(detail.plugin.id), detail);
    void queryClient.invalidateQueries({ queryKey: consentKeys.permissions(detail.plugin.id) });
  },
  // The review dialog shows the failure inline and stays open.
  meta: { errorToast: false },
});
const answer = mutationOptions({
  mutationKey: ['pluginConsent', 'answer'],
  mutationFn: ({
    requestId,
    decision,
  }: {
    requestId: string;
    decision: CapabilityConsentDecision;
  }) => serviceApi().answerPluginConsent(requestId, decision),
  meta: { errorToast: false },
});

/**
 * Consent writes. `allow`, `answer`, and `acceptReview` reject for their dialogs to show failures
 * inline; the switch writes (`revoke`, `setResident`) toast theirs and reject, so a switch reverts.
 */
export function usePluginConsentMutations() {
  const allowAsync = useMutation(allow, queryClient).mutateAsync;
  const revokeAsync = useMutation(revoke, queryClient).mutateAsync;
  const residentAsync = useMutation(resident, queryClient).mutateAsync;
  const acceptAsync = useMutation(accept, queryClient).mutateAsync;
  const answerAsync = useMutation(answer, queryClient).mutateAsync;
  return useMemo(
    () => ({
      allow: allowAsync,
      revoke: revokeAsync,
      setResident: residentAsync,
      acceptReview: acceptAsync,
      answer: answerAsync,
    }),
    [acceptAsync, allowAsync, answerAsync, residentAsync, revokeAsync],
  );
}
