import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  MARKETPLACE_CATEGORIES,
  type MarketplaceCatalogEntry,
  type MarketplaceCategory,
  type MarketplaceLocalized,
} from '@atd/agent-contracts';
import { bridgeKeys, wireServiceBridge } from '../../lib/bridge-cache';
import { messageOf } from '../../lib/errors';
import { queryClient } from '../../lib/query-client';
import { serviceApi } from './extension-writes';
import { useServiceStatus } from './use-service';

export const MARKETPLACE_CATALOG_KEY = [...bridgeKeys.serviceLists, 'pluginCatalog'] as const;

/** Picks the localized string for the current renderer language (`zh*` -> `zh`, else `en`). */
export function pickMarketplaceText(text: MarketplaceLocalized, language: string): string {
  return language.toLowerCase().startsWith('zh') ? text.zh : text.en;
}

/** Matches a catalog entry against a search query across bilingual title, tagline, summary, and id. */
export function matchesMarketplaceQuery(entry: MarketplaceCatalogEntry, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    entry.id.toLowerCase().includes(needle) ||
    entry.title.en.toLowerCase().includes(needle) ||
    entry.title.zh.toLowerCase().includes(needle) ||
    entry.tagline.en.toLowerCase().includes(needle) ||
    entry.tagline.zh.toLowerCase().includes(needle) ||
    entry.summary.en.toLowerCase().includes(needle) ||
    entry.summary.zh.toLowerCase().includes(needle)
  );
}

/** Groups catalog entries in canonical shelf order, omitting empty categories. */
export function groupMarketplaceShelves(
  entries: readonly MarketplaceCatalogEntry[],
): Array<{ category: MarketplaceCategory; entries: MarketplaceCatalogEntry[] }> {
  const buckets = new Map<MarketplaceCategory, MarketplaceCatalogEntry[]>();
  for (const entry of entries) {
    const list = buckets.get(entry.category);
    if (list) list.push(entry);
    else buckets.set(entry.category, [entry]);
  }
  return MARKETPLACE_CATEGORIES.flatMap((category) => {
    const list = buckets.get(category);
    return list?.length ? [{ category, entries: list }] : [];
  });
}

/**
 * Curated official marketplace catalog from `GET /v1/plugins/catalog`, merged server-side with
 * installed, enabled, and connection state. Invalidates automatically on `extensions` change events
 * and when the service reconnects.
 */
export function useMarketplaceCatalog() {
  const serviceStatus = useServiceStatus().status;
  const connected = serviceStatus?.state === 'connected';
  const epoch = serviceStatus?.epoch ?? null;
  const bridge = window.desktop?.service;

  useEffect(() => {
    if (!bridge) return;
    let wasConnected = connected;
    let wasEpoch = epoch;
    return bridge.onChange((event) => {
      if (event.type === 'extensions') {
        void queryClient.invalidateQueries({ queryKey: MARKETPLACE_CATALOG_KEY });
      } else if (event.type === 'status') {
        const nextConnected = event.status.state === 'connected';
        const nextEpoch = event.status.epoch;
        const epochChanged = wasEpoch !== null && nextEpoch !== null && nextEpoch !== wasEpoch;
        if (nextConnected && (!wasConnected || epochChanged)) {
          void queryClient.invalidateQueries({ queryKey: MARKETPLACE_CATALOG_KEY });
        }
        wasConnected = nextConnected;
        wasEpoch = nextEpoch;
      }
    });
  }, [bridge, connected, epoch]);

  const { data, error, isLoading, refetch } = useQuery(
    {
      queryKey: MARKETPLACE_CATALOG_KEY,
      queryFn: () => {
        const api = serviceApi();
        wireServiceBridge(api);
        return api.pluginCatalog();
      },
      enabled: Boolean(bridge) && connected,
      staleTime: 60_000,
      gcTime: Infinity,
      meta: { errorToast: false },
    },
    queryClient,
  );

  return {
    catalog: data ?? null,
    plugins: data?.plugins ?? [],
    loading: isLoading,
    error: error ? messageOf(error) : null,
    stale: data?.stale ?? false,
    offline: data?.offline ?? false,
    refresh: () => void refetch(),
  };
}
