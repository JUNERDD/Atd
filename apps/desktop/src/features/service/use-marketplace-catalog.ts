import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  MARKETPLACE_CATEGORIES,
  type MarketplaceCatalogEntry,
  type MarketplaceCategory,
  type MarketplaceLocalized,
} from '@atd/agent-contracts';
import { rankByQuery, type FieldsMatch } from '@atd/ui/lib/fuzzy-match';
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

export type MarketplaceMatchField = 'title' | 'tagline';

type MarketplaceSearchField =
  | MarketplaceMatchField
  | 'id'
  | 'altTitle'
  | 'altTagline'
  | 'summary'
  | 'altSummary';

export interface MarketplaceMatchedEntry {
  entry: MarketplaceCatalogEntry;
  match: FieldsMatch<MarketplaceMatchField> | null;
}

/**
 * Fuzzy-matches and ranks catalog entries via `@atd/ui/lib/fuzzy-match` across the active locale's
 * title/tagline plus the other locale, summary, and slug, returning highlight ranges for the
 * displayed `title` and `tagline`.
 */
export function rankMarketplaceEntries(
  entries: readonly MarketplaceCatalogEntry[],
  query: string,
  language: string,
): MarketplaceMatchedEntry[] {
  const isZh = language.toLowerCase().startsWith('zh');
  return rankByQuery<MarketplaceCatalogEntry, MarketplaceSearchField>(entries, query, (entry) => {
    const title = isZh ? entry.title.zh : entry.title.en;
    const tagline = isZh ? entry.tagline.zh : entry.tagline.en;
    const altTitle = isZh ? entry.title.en : entry.title.zh;
    const altTagline = isZh ? entry.tagline.en : entry.tagline.zh;
    const summary = isZh ? entry.summary.zh : entry.summary.en;
    const altSummary = isZh ? entry.summary.en : entry.summary.zh;
    return {
      title,
      tagline,
      id: entry.id,
      altTitle: altTitle !== title ? altTitle : undefined,
      altTagline: altTagline !== tagline ? altTagline : undefined,
      summary: summary !== tagline ? summary : undefined,
      altSummary: altSummary !== summary && altSummary !== altTagline ? altSummary : undefined,
    };
  }).map(({ item, match }) => ({
    entry: item,
    match: match
      ? { score: match.score, ranges: { title: match.ranges.title, tagline: match.ranges.tagline } }
      : null,
  }));
}

/** Groups matched catalog entries in canonical shelf order, omitting empty categories. */
export function groupMarketplaceShelves(
  items: readonly MarketplaceMatchedEntry[],
): Array<{ category: MarketplaceCategory; items: MarketplaceMatchedEntry[] }> {
  const buckets = new Map<MarketplaceCategory, MarketplaceMatchedEntry[]>();
  for (const item of items) {
    const list = buckets.get(item.entry.category);
    if (list) list.push(item);
    else buckets.set(item.entry.category, [item]);
  }
  return MARKETPLACE_CATEGORIES.flatMap((category) => {
    const list = buckets.get(category);
    return list?.length ? [{ category, items: list }] : [];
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
