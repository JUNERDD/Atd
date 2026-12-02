import { useMemo } from 'react';
import { mutationOptions, useMutation, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import {
  parse,
  PluginRuntimeStatusSchema,
  type McpApprovalRequestResult,
  type PluginDetail,
  type PluginRuntimeStatus,
} from '@atd/agent-contracts';
import { bridgeKeys, wireServiceBridge } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import { extensionWrite, serviceApi, SWITCH_KEY } from './extension-writes';
import { asPluginDetail } from './plugin-rows';
import { serviceListKeys } from './use-service';

/**
 * A plugin's runtime and development mode over the service bridge (cross-contracts C22–C24,
 * C27). The status sits under `bridgeKeys.serviceLists`, so the `extensions` invalidation the
 * service sends when a runtime starts, stops or fails reloads it; each write shows what it answers
 * at once. Answers are checked against the contract before the page reads them.
 */

/** How often a running runtime's memory and CPU are read again: the service's sample interval. */
const USAGE_REFRESH_MS = 10_000;

const runtimeKey = (id: string) => [...bridgeKeys.serviceLists, 'pluginRuntime', id];

const show = (status: PluginRuntimeStatus) => {
  queryClient.setQueryData(runtimeKey(status.pluginId), status);
  return status;
};
const showDetail = (detail: PluginDetail) => {
  queryClient.setQueryData(serviceListKeys.plugin(detail.plugin.id), detail);
  return detail;
};
const asStatus = (value: unknown) => parse(PluginRuntimeStatusSchema, value);

/** The runtime of a plugin that declares one (`PluginSummary.runtime`); null until read. */
export function usePluginRuntime(id: string, enabled: boolean) {
  const bridge = window.desktop?.service;
  const { data, error, refetch } = useQuery(
    {
      queryKey: runtimeKey(id),
      queryFn: async () => {
        if (!bridge) throw new Error('Open the desktop app to manage the service.');
        wireServiceBridge(bridge);
        return asStatus(await bridge.pluginRuntime(id));
      },
      enabled: Boolean(bridge) && enabled,
      // Starts, stops and failures announce themselves; usage samples do not.
      refetchInterval: (query) =>
        query.state.data?.state === 'running' ? USAGE_REFRESH_MS : false,
      // The page shows a failed read in place, with its retry.
      meta: { errorToast: false },
    },
    queryClient,
  );
  return { status: data ?? null, failed: Boolean(error), retry: () => void refetch() };
}

export type RuntimeAction = 'restart' | 'stop';

const action = mutationOptions({
  mutationKey: ['pluginRuntime', 'action'],
  mutationFn: async ({ id, action }: { id: string; action: RuntimeAction }) =>
    show(
      asStatus(
        await (action === 'restart'
          ? serviceApi().restartPluginRuntime(id)
          : serviceApi().stopPluginRuntime(id)),
      ),
    ),
});
const withdrawTrust = mutationOptions({
  mutationKey: [SWITCH_KEY, 'pluginTrust'],
  mutationFn: async ({ id }: { id: string }) =>
    show(asStatus(await serviceApi().withdrawPluginTrust(id))),
});
const follow = mutationOptions({
  mutationKey: [SWITCH_KEY, 'pluginDevelopment'],
  mutationFn: async ({ id, follow }: { id: string; follow: boolean }) =>
    showDetail(asPluginDetail(await serviceApi().setPluginDevelopment(id, follow))),
});
// Holds the plugin busy, so its page does not update or uninstall it while it reinstalls.
const reinstall = extensionWrite('plugin', async ({ id }: { id: string }) =>
  showDetail(asPluginDetail(await serviceApi().reinstallPluginDevelopment(id))),
);

/**
 * Runtime writes for one plugin: `run` restarts or stops it and `pending` names the action in
 * flight; `withdrawTrust` (a switch: it toasts and rejects, so the switch reverts) runs it
 * sandboxed again. Development writes: `setFollow` (a switch, the same way) and `reinstall`, which
 * toasts a failure to reach the service; a failed reinstall itself shows in `development.failure`.
 */
export function usePluginRuntimeMutations(id: string) {
  const running = useMutation(action, queryClient);
  const withdrawing = useMutation(withdrawTrust, queryClient);
  const following = useMutation(follow, queryClient);
  const reinstalling = useMutation(reinstall, queryClient);
  const reinstallPlugin = reinstalling.mutate;
  const run = running.mutate;
  const withdraw = withdrawing.mutateAsync;
  const setFollow = following.mutateAsync;
  const pending =
    running.isPending && running.variables.id === id ? running.variables.action : null;
  const withdrawPending = withdrawing.isPending && withdrawing.variables.id === id;
  const followPending = following.isPending && following.variables.id === id;
  const reinstallPending = reinstalling.isPending && reinstalling.variables.id === id;
  return useMemo(
    () => ({
      run: (next: RuntimeAction) => run({ id, action: next }),
      pending,
      withdrawTrust: () => withdraw({ id }),
      withdrawPending,
      setFollow: (next: boolean) => setFollow({ id, follow: next }),
      followPending,
      reinstall: () => reinstallPlugin({ id }),
      reinstallPending,
    }),
    [
      followPending,
      id,
      pending,
      reinstallPending,
      reinstallPlugin,
      run,
      setFollow,
      withdraw,
      withdrawPending,
    ],
  );
}

/**
 * Shows the shell's native trust dialog for the plugin's runtime (C22); the shell records the
 * trust itself on Trust, and the service announces it. Answers what to tell the user: nothing
 * when it was trusted or the user cancelled, otherwise why it could not be trusted.
 */
export async function requestPluginTrust(
  id: string,
  name: string,
  t: TFunction<'settings'>,
): Promise<string | null> {
  const result: McpApprovalRequestResult = await serviceApi().requestPluginTrust(id);
  if (result.approved) {
    await queryClient.invalidateQueries({ queryKey: runtimeKey(id) });
    return null;
  }
  switch (result.reason) {
    case 'cancelled':
      return null;
    case 'changed':
      return t('extensions.plugins.runtime.trust.changed', { name });
    case 'unavailable':
      return t('extensions.plugins.runtime.trust.unavailable', { name });
    case 'busy':
      return t('extensions.plugins.runtime.trust.busy');
    default: {
      const _exhaustive: never = result.reason;
      return _exhaustive;
    }
  }
}
