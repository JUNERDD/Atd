import { useDeferredValue, useMemo, useState } from 'react';
import type { Lang } from '../../../i18n/routes';
import { createPluginsSearch, type PluginSearchHit, type PluginsSearch } from './engine';

export type PluginsSearchStatus = 'idle' | 'loading' | 'ready' | 'failed';

/** Lazily loads MiniSearch and this language's plugin records on first open. */
export function usePluginsSearch(lang: Lang, query: string) {
  const [search, setSearch] = useState<PluginsSearch | null>(null);
  const [loading, setLoading] = useState<'idle' | 'loading' | 'failed'>('idle');

  const load = () => {
    if (search || loading === 'loading') return;
    setLoading('loading');
    createPluginsSearch(lang).then(
      (created) => {
        setSearch(() => created);
        setLoading('idle');
      },
      () => setLoading('failed'),
    );
  };

  const deferred = useDeferredValue(query.trim());
  const hits = useMemo<PluginSearchHit[]>(
    () => (search && deferred ? search(deferred) : []),
    [search, deferred],
  );
  const status: PluginsSearchStatus = search ? 'ready' : loading;
  return { status, hits, load };
}
