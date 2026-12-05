import { useDeferredValue, useMemo, useState } from 'react';
import type { Lang } from '../../../i18n/routes';
import { createDocsSearch, type DocSearchHit, type DocsSearch } from './engine';

export type DocsSearchStatus = 'idle' | 'loading' | 'ready' | 'failed';

/**
 * The search, loaded when `load` is first called, from the event that opens it (the records and
 * the index library are chunks of their own), and its results for `query`, a render behind the
 * keystrokes. After a failed load, the next `load` tries again.
 */
export function useDocsSearch(lang: Lang, query: string) {
  const [search, setSearch] = useState<DocsSearch | null>(null);
  const [loading, setLoading] = useState<'idle' | 'loading' | 'failed'>('idle');

  const load = () => {
    if (search || loading === 'loading') return;
    setLoading('loading');
    createDocsSearch(lang).then(
      (created) => {
        setSearch(() => created);
        setLoading('idle');
      },
      () => setLoading('failed'),
    );
  };

  const deferred = useDeferredValue(query.trim());
  const hits = useMemo<DocSearchHit[]>(
    () => (search && deferred ? search(deferred) : []),
    [search, deferred],
  );
  const status: DocsSearchStatus = search ? 'ready' : loading;
  return { status, hits, load };
}
