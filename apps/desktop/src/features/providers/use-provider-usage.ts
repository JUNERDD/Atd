import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { connectionUsageRevision } from '@atd/agent-contracts';
import type { Connection, ProviderUsage } from '../../client/providers/schema';
import type { SettingsSnapshot } from '../../client/settings-contract';
import { queryClient } from '../../lib/query-client';
import { useSettingsSnapshot } from '../settings/use-settings';

/** ChatGPT OAuth manages plan usage externally through ChatGPT settings rather than a local API. */
export function isChatGPTConnection(connection: Connection | null | undefined): boolean {
  return connection?.provider === 'openai' && connection.authType === 'oauth';
}

export type UsageUnavailableKey =
  | 'connections.usage.unavailable'
  | 'connections.usage.unavailableOauth'
  | 'connections.usage.unreadable'
  | 'connections.usage.unreadableOauth';

/** Picks copy matching both auth kind (OAuth vs API key) and keychain failure mode. */
export function usageUnavailableKey(
  connection: Pick<Connection, 'authType' | 'credentialIssue'>,
): UsageUnavailableKey {
  if (connection.credentialIssue === 'unreadable') {
    return connection.authType === 'oauth'
      ? 'connections.usage.unreadableOauth'
      : 'connections.usage.unreadable';
  }
  return connection.authType === 'oauth'
    ? 'connections.usage.unavailableOauth'
    : 'connections.usage.unavailable';
}

/**
 * Whether an automatic usage read is allowed for this connection on its own. A credential issue
 * must not hit the keychain again (macOS re-prompts on every failed read), and ChatGPT OAuth
 * manages plan usage in ChatGPT settings rather than through a local usage endpoint.
 */
export function providerUsageAvailable(connection: Connection | null): boolean {
  return Boolean(
    connection?.connected && !connection.credentialIssue && !isChatGPTConnection(connection),
  );
}

/**
 * Whether the sequential keychain status probe has finished without encountering an unreadable
 * credential. Automatic usage reads wait on this gate across every surface so an unprobed sibling
 * never triggers cascading macOS keychain prompts.
 */
export function providerStatusesReady(snapshot: SettingsSnapshot | null): boolean {
  return (
    snapshot?.providerStatusesChecked === true &&
    !snapshot.connections.some((item) => item.credentialIssue === 'unreadable')
  );
}

/**
 * Where a connection's usage read stands, which every usage surface draws from:
 * - `blocked`: no read is possible (disconnected, a credential issue, ChatGPT OAuth, or the
 *   service answered that the connection has no credential); surfaces show no numbers or action.
 * - `paused`: reads are possible, but automatic ones are off (the keychain status probe is not
 *   ready, or the surface turned them off) and nothing was read yet; a manual refresh still runs.
 * - `loading`: a read is running, or about to, with nothing to show yet.
 * - `error`: the read failed and there is nothing to show.
 * - `ok`: a read settled. Its data stays after a failed refresh, so stale data wins over an error.
 */
export type ProviderUsageReadPhase = 'blocked' | 'paused' | 'loading' | 'error' | 'ok';

/** The read phase, or `none` for a connection whose report says it publishes no usage. */
export type ProviderUsagePhase = 'none' | ProviderUsageReadPhase;

export function usageReadPhase(state: {
  available: boolean;
  automatic: boolean;
  settingsLoading: boolean;
  data: ProviderUsage | undefined;
  fetching: boolean;
  failed: boolean;
}): ProviderUsageReadPhase {
  if (!state.available || state.data?.kind === 'unavailable') return 'blocked';
  if (state.data) return 'ok';
  if (state.fetching) return 'loading';
  if (state.failed) return 'error';
  // The snapshot that decides the status gate may still be loading; that is not a pause.
  return state.automatic || state.settingsLoading ? 'loading' : 'paused';
}

/**
 * The provider-reported allowance for one connection. The service caches successful reads for
 * 30 seconds and the renderer shares one cache entry, so a settings row and its dialog make a
 * single request; providers without a usage API answer `unsupported` without failing the row.
 * `phase` adds the connection's report to `readPhase`; surfaces that only show a reported
 * allowance pass `automatic` false for a connection without one, so it is never read on its own.
 */
export function useProviderUsage(connection: Connection | null, automatic = true) {
  const bridge = window.desktop?.settings.providers;
  const { snapshot, loading: settingsLoading } = useSettingsSnapshot();
  const statusesReady = providerStatusesReady(snapshot);
  const available = providerUsageAvailable(connection);
  const reads = Boolean(bridge && automatic && statusesReady);
  // A manual refresh must reach the provider, not the service's 30-second cache.
  const forceRefresh = useRef(false);
  const query = useQuery(
    {
      // A replaced credential or changed configuration changes the usage identity, so it fetches
      // usage again instead of keeping the previous account's allowance; switching the model,
      // effort or context window keeps it, so the cached allowance stays on screen.
      queryKey: [
        'providers',
        'usage',
        connection?.connectionId,
        connection ? connectionUsageRevision(connection) : undefined,
      ],
      queryFn: async (): Promise<ProviderUsage> => {
        if (!bridge || !connection) throw new Error('The provider bridge is unavailable.');
        const refresh = forceRefresh.current;
        forceRefresh.current = false;
        const usage = await bridge.usage(connection.connectionId, refresh);
        // A failed read keeps the previous snapshot in `data` and surfaces as a rejected refresh,
        // instead of replacing usable windows with the service's error payload.
        if (usage.kind === 'error') throw new Error(usage.message);
        return usage;
      },
      enabled: reads && available,
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      meta: { errorToast: false },
    },
    queryClient,
  );
  const readPhase = usageReadPhase({
    available,
    automatic: reads,
    settingsLoading,
    data: query.data,
    fetching: query.isFetching,
    failed: query.isError,
  });
  const phase: ProviderUsagePhase = connection?.usageReport ? readPhase : 'none';
  return {
    ...query,
    statusesReady,
    settingsLoading,
    readPhase,
    phase,
    refresh: () => {
      forceRefresh.current = true;
      return query.refetch();
    },
  };
}
