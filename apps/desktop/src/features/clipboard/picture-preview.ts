import { useEffect, useLayoutEffect } from 'react';
import { hashKey, queryOptions, useQuery } from '@tanstack/react-query';
import { queryClient } from '../../lib/query-client';
import { prefetchApplicationIcon } from '../computer/application-icon-query';
import { clipboard, type Clip, type Row } from './records';

const pictures = ['clipboard-picture'] as const;

function hasPicture(item: Clip) {
  return item.kind === 'image' || item.hasSnapshot === true;
}

function pictureKey({ id, copiedAt }: Clip) {
  return [...pictures, id, copiedAt] as const;
}

function pictureQuery(item: Clip, visible = true) {
  return queryOptions({
    queryKey: pictureKey(item),
    enabled: visible,
    queryFn: async ({ signal }) => {
      const data = await clipboard().image(item.id);
      signal.throwIfAborted();
      const image = new Image();
      image.alt = '';
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      return image;
    },
    staleTime: Infinity,
    // Evict by viewport and history membership below. An idle timer could
    // otherwise discard the very picture the user is about to select. Empty
    // observers created by a new copy while hidden need no retention.
    gcTime: visible ? Infinity : 0,
    networkMode: 'always',
    meta: { errorToast: false },
  });
}

export function usePicture(item: Clip, visible: boolean) {
  return useQuery(pictureQuery(item, visible), queryClient);
}

/** Only archived pictures, never original files. Keep the selected record and
 * the visible rows plus one neighbor on either side for arrow navigation. */
export function useWarmPictures(
  rows: Row[],
  index: number,
  first: number,
  last: number,
  visible: boolean,
) {
  useEffect(() => {
    const start = Math.max(0, first - 1);
    const viewport = rows
      .slice(start, last + 2)
      .map(({ item }, i) => ({ item, distance: Math.abs(start + i - index) }))
      .sort((a, b) => a.distance - b.distance);
    const nearby = viewport.filter(({ item }) => hasPicture(item));
    const keep = new Map(nearby.map(({ item }) => [item.id, item.copiedAt]));
    const current = rows[visible ? index : 0]?.item;
    if (current && hasPicture(current)) keep.set(current.id, current.copiedAt);
    queryClient.removeQueries({
      queryKey: pictures,
      predicate: ({ queryKey: [, id, copiedAt], state }) =>
        typeof id !== 'string' ||
        keep.get(id) !== copiedAt ||
        (!visible && id !== current?.id && state.fetchStatus === 'fetching'),
    });
    if (!visible) {
      // The mounted, hidden page already has the unfiltered list. Prepare
      // only its default selection, without waiting for a visible frame.
      if (current && hasPicture(current)) void queryClient.prefetchQuery(pictureQuery(current));
      return;
    }

    // A selected picture requests immediately. Warm neighbors serially after
    // paint so a fast scroll doesn't fan out a screenful of native decodes.
    let stopped = false;
    async function warm() {
      for (const { item } of nearby) {
        if (stopped || document.documentElement.dataset.windowVisible !== 'true') break;
        if (item !== current) await queryClient.prefetchQuery(pictureQuery(item));
      }
    }
    async function warmSources() {
      for (const id of new Set(viewport.map(({ item }) => item.sourceBundleId))) {
        if (stopped || document.documentElement.dataset.windowVisible !== 'true') break;
        if (id) await prefetchApplicationIcon(id);
      }
    }
    const frame = requestAnimationFrame(() => {
      void warm();
      void warmSources();
    });
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
    };
  }, [rows, index, first, last, visible]);
}

/** The native history can be cleared, trimmed or replaced while its window is hidden. */
export function usePrunePictures(records: readonly Clip[] | undefined) {
  useLayoutEffect(() => {
    const cached = queryClient.getQueryCache().findAll({ queryKey: pictures });
    if (!cached.length) return;
    const stale = new Set(cached.map(({ queryHash }) => queryHash));
    for (const item of records ?? []) {
      if (hasPicture(item)) stale.delete(hashKey(pictureKey(item)));
      if (!stale.size) break;
    }
    queryClient.removeQueries({
      queryKey: pictures,
      predicate: (query) => stale.has(query.queryHash),
    });
  }, [records]);
}
