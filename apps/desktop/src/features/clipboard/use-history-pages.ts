import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  keepPreviousData,
  skipToken,
  useQueries,
  useQuery,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { queryClient } from '../../lib/query-client';
import { CLIPBOARD_PAGE_SIZE as size } from '../../native-bridge/clipboard-calls';
import { onWindowVisible } from '../../window-state';
import { clipboard, historyRows, type Clip, type Filter, type HistoryState } from './records';

const historyKey = ['clipboard-history'] as const;
const firstPage = [...historyKey, 0] as const;
type Scope = { query: string; filter: Filter };
const initial: Scope = { query: '', filter: 'all' };
const policy = {
  gcTime: 0,
  staleTime: Infinity,
  networkMode: 'always',
  meta: { errorToast: false },
} as const;

async function refresh() {
  // A copy can land while the initial native read is still in flight. Invalidate
  // from page zero first, then let its revision choose the other page keys.
  await queryClient.cancelQueries({ queryKey: firstPage });
  await queryClient.invalidateQueries({
    queryKey: historyKey,
    predicate: (entry) => entry.queryKey[1] === 0 || entry.state.status === 'error',
  });
}

function useFirstPage(retain: boolean) {
  const [request, setRequest] = useState(initial);
  const [ready, setReady] = useState(initial);
  const delayed = !!request.query.trim() && request !== ready;
  useEffect(() => {
    if (!delayed) return;
    const timer = window.setTimeout(() => setReady(request), 60);
    return () => window.clearTimeout(timer);
  }, [delayed, request]);
  const bridge = clipboard();
  useEffect(() => {
    // Subscription also emits synchronously. The query owns the initial read.
    let subscribed = false;
    const unsubscribe = bridge.subscribe(() => {
      if (subscribed) void refresh();
    });
    subscribed = true;
    return unsubscribe;
  }, [bridge]);

  const first = useQuery(
    {
      ...policy,
      queryKey: [...firstPage, request],
      enabled: !delayed,
      ...(retain ? { placeholderData: keepPreviousData } : {}),
      queryFn: async ({ signal }) => {
        const state = await bridge.read({ ...request, offset: 0 });
        signal.throwIfAborted();
        return { scope: request, state };
      },
    },
    queryClient,
  );
  return {
    request,
    setRequest,
    flush: () => setReady(request),
    pending: first.isPlaceholderData || first.isPending,
    first,
  };
}

function combine(results: UseQueryResult<HistoryState>[]) {
  return {
    pages: results.map((result) => result.data),
    failed: results.some((r) => r.isError),
    loading: results.some((r) => r.isFetching),
  };
}

function pageStart(index: number) {
  return Math.floor(index / size) * size;
}

// Positions are navigation intents. Only an ID can follow a record across a reorder.
type Target =
  | { kind: 'first' }
  | { kind: 'position'; position: number }
  | { kind: 'record'; id: string; revision: number; position: number };
const top: Target = { kind: 'first' };

function useTarget(scope: Scope, state: HistoryState | undefined, target: Target) {
  const { revision, matchedCount } = state ?? {};
  const id =
    target.kind === 'record' && revision !== target.revision && matchedCount
      ? target.id
      : undefined;
  const local = id ? state?.records.findIndex((row) => row.id === id) : undefined;
  const locate = local === -1;
  const lookup = useQuery(
    {
      ...policy,
      queryKey: [...historyKey, 'locate', scope, revision, id],
      queryFn:
        locate && id
          ? async ({ signal }) => {
              const page = await clipboard().read({ ...scope, offset: 0, locateId: id });
              signal.throwIfAborted();
              return page;
            }
          : skipToken,
    },
    queryClient,
  );
  const page = locate && lookup.data?.revision === revision ? lookup.data : undefined;
  // A missing ID in a partial index is not evidence of deletion. Only a confirmed
  // miss in this exact ordering allows falling back to the first record.
  const position = locate
    ? page?.locatedIndex
    : (local ?? (target.kind === 'first' ? 0 : target.position));
  return {
    index:
      locate && !page
        ? -1
        : position !== undefined && position < (matchedCount ?? 0)
          ? position
          : 0,
    removed: locate && !!page && position === undefined,
    page,
    failed: locate && lookup.isError,
    loading: locate && lookup.isFetching,
  };
}

/** Keep the first page, keyboard selection and viewport resident. During a search
 * the displayed page owns the scope of every row, including highlights and previews. */
export function useHistoryPages(today: number) {
  const { t, i18n } = useTranslation('clipboard');
  const visible = useSyncExternalStore(
    onWindowVisible,
    () => document.documentElement.dataset.windowVisible === 'true',
  );
  // Only the currently displayed scope can furnish a placeholder. Never revive
  // the observer's last success after a failure or across window presentations.
  const [displayed, setDisplayed] = useState<Scope>();
  const { request, setRequest, flush, pending, first } = useFirstPage(visible && !!displayed);
  const scope = first.data?.scope ?? request;
  const state = first.data?.state;
  const count = state?.matchedCount ?? 0;
  const [viewport, setViewport] = useState(0);
  const moveViewport = useCallback((start: number) => setViewport(pageStart(start)), []);
  const [target, setTarget] = useState<Target>(top);
  const [steps, setSteps] = useState(0);
  if (first.data?.scope !== displayed) {
    setDisplayed(first.data?.scope);
    setViewport(0);
    setTarget(
      count && steps ? { kind: 'position', position: ((steps % count) + count) % count } : top,
    );
    setSteps(0);
  }
  const resolved = useTarget(scope, state, target);
  const { index } = resolved;
  if (resolved.removed || (state && !count && target !== top)) setTarget(top);
  const selected = pageStart(index);
  const offsets = useMemo(() => {
    if (!visible) return [];
    const pages = new Set<number>();
    for (const start of [viewport, selected]) {
      for (const offset of [start - size, start, start + size]) {
        if (offset > 0 && offset < count) pages.add(offset);
      }
    }
    return [...pages].sort((a, b) => a - b);
  }, [visible, viewport, selected, count]);
  const rest = useQueries(
    {
      queries: offsets.map((offset) => ({
        ...policy,
        queryKey: [...historyKey, offset, scope, state?.revision],
        initialData: offset === selected ? resolved.page : undefined,
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          const page = await clipboard().read({ ...scope, offset });
          signal.throwIfAborted();
          return page;
        },
      })),
      combine,
    },
    queryClient,
  );
  const { rows, indexById, records } = useMemo(() => {
    const pages = state ? [{ offset: 0, records: state.records }] : [];
    for (const [i, page] of rest.pages.entries()) {
      if (page && page.revision === state?.revision)
        pages.push({ offset: offsets[i]!, records: page.records });
    }
    return historyRows(pages, scope.query, today, i18n.language, t);
  }, [state, rest.pages, offsets, scope, today, i18n.language, t]);

  const item = rows.get(index)?.item;
  // A wrapped arrow can land on a page that is still loading. Bind that choice
  // to its record as soon as it arrives, before the next history mutation.
  if (target.kind === 'position' && state && item && scope === displayed)
    setTarget({ kind: 'record', id: item.id, position: index, revision: state.revision });
  const interactive = visible && !pending && !first.isError && !state?.storageError && index >= 0;
  function canAct(clip: Clip) {
    const position = indexById.get(clip.id);
    return (
      interactive && position !== undefined && rows.get(position)?.item.copiedAt === clip.copiedAt
    );
  }
  function select(id: string) {
    const position = indexById.get(id);
    if (interactive && state && position !== undefined)
      setTarget({ kind: 'record', id, position, revision: state.revision });
  }
  function navigate(step: number) {
    if (pending) {
      setSteps((n) => n + step);
      flush();
    } else if (interactive && count && state) {
      const position = (index + step + count) % count;
      setTarget({ kind: 'position', position });
    }
  }
  function change(next: Scope) {
    setRequest(next);
    setSteps(0);
  }
  function reset() {
    change(initial);
    setDisplayed(undefined);
    setTarget(top);
    setViewport(0);
  }
  return {
    state,
    scope,
    canAct,
    visible,
    query: request.query,
    filter: request.filter,
    change,
    reset,
    flush,
    pending: visible && pending,
    interactive,
    loading: first.isFetching || resolved.loading || rest.loading,
    failed: first.isError || resolved.failed || rest.failed,
    refresh,
    records,
    rows,
    index,
    item,
    count,
    select,
    navigate,
    setViewport: moveViewport,
  };
}
