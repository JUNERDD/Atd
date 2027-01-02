import { createContext, useEffect, useLayoutEffect, useState } from 'react';
import type { CallResult } from '../../native-bridge/client';
import { onWindowVisible } from '../../window-state';
import { prefetchApplicationIcon } from '../computer/application-icon-query';
import { usePrunePictures } from './picture-preview';
import type { Clip } from './records';

type Artwork = {
  icons: Map<string, { copiedAt: number; image: string }>;
  previews: Map<string, CallResult<'clips.filePreview'>>;
};

export const ArtworkContext = createContext<Artwork | null>(null);

/** Icons survive reopening. File previews belong to one visible presentation.
 * Neither outlives the corresponding history entry or follows a new copy of that file. */
export function useClipboardArtwork(records: readonly Clip[] | undefined, siteIcons: boolean) {
  usePrunePictures(records);
  const latestSource = records?.[0]?.sourceBundleId;
  useEffect(() => {
    if (latestSource) void prefetchApplicationIcon(latestSource);
  }, [latestSource]);
  const [cache] = useState<Artwork>(() => ({ icons: new Map(), previews: new Map() }));
  useLayoutEffect(
    () =>
      onWindowVisible(() => {
        if (document.documentElement.dataset.windowVisible !== 'true') cache.previews.clear();
      }),
    [cache],
  );
  useLayoutEffect(() => {
    const { icons, previews } = cache;
    if (!icons.size && !previews.size) return;
    const stale = new Set(icons.keys());
    const removed = new Set(previews.keys());
    for (const item of records ?? []) {
      if (item.kind !== 'file' && item.kind !== 'image' && !(item.kind === 'link' && siteIcons))
        continue;
      if (icons.get(item.id)?.copiedAt === item.copiedAt) stale.delete(item.id);
      if (removed.size && item.kind === 'file') {
        for (const key of removed) {
          if (key.startsWith(`${item.id}:${item.copiedAt}:`)) removed.delete(key);
        }
      }
      if (!stale.size && !removed.size) break;
    }
    for (const id of stale) icons.delete(id);
    for (const key of removed) previews.delete(key);
  }, [cache, records, siteIcons]);
  return cache;
}
