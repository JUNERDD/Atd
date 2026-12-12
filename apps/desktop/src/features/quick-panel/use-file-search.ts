import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { matchFields } from '@atd/ui/lib/fuzzy-match';
import type { FileSearchReply, FileSearchResult } from '@atd/agent-contracts';
import type { FileSearchBridge } from '../../client/contract';
import type { FileRef } from '../../client/agent/task-schema';
import { onWindowVisible } from '../../window-state';

function isWindowVisible(): boolean {
  return (
    document.documentElement.dataset.windowVisible !== 'false' &&
    document.visibilityState !== 'hidden'
  );
}

const DEBOUNCE_MS = 120;
/** Recent files for an empty query, search matches otherwise (plan 1.9). */
const RECENT_LIMIT = 8;
const MATCH_LIMIT = 20;
/** While the index is still being built or reopened, an open panel asks again this often. */
const REFRESH_MS = 2000;
/** Safely inside the service's 10-minute result-id TTL on the window's persistent channel. */
const FRESH_TTL_MS = 9 * 60 * 1000;
/** Minimum age before a composer focus re-warms the empty-query recent files cache. */
const WARM_STALE_MS = 30 * 1000;
/** Minimum age before opening `@` re-queries an already-fresh empty-query reply. */
const OPEN_REVALIDATE_MIN_MS = 10 * 1000;

/**
 * Why file search offers nothing: no desktop bridge, no file search on this system, an index the
 * service is still trying to open, or a request that failed.
 */
export type FileSearchOff = 'desktop' | 'unsupported' | 'retrying' | 'failed';

export type FileSearchState =
  | { status: 'unavailable'; reason: FileSearchOff }
  | { status: 'loading' }
  | {
      status: 'ready';
      /** Each `match` belongs to the current query. */
      results: FileSearchResult[];
      /**
       * `partial`: the search ran out of time or the index fell behind, so files may be missing.
       * `indexing`: the index is still being built; the rows cover the files found so far.
       */
      coverage: 'complete' | 'partial' | 'indexing';
      /** Stores the files behind the ids as resources (service); rejects with a message to show. */
      attach: (resultIds: string[]) => Promise<FileRef[]>;
    };

interface Settled {
  bridge: FileSearchBridge;
  /** Monotonic timestamp (`performance.now()`) when this reply landed on the window's channel. */
  settledAt: number;
  query: string;
  state: Exclude<FileSearchReply['state'], 'superseded'> | 'failed';
  reason: FileSearchReply['reason'];
  results: FileSearchResult[];
}

let warmEmptyReply: Settled | null = null;
let warmExpireTimer: ReturnType<typeof setTimeout> | null = null;
let warmingBridge: FileSearchBridge | null = null;
const warmListeners = new Set<() => void>();

function notifyWarmListeners(): void {
  for (const listener of warmListeners) listener();
}

function setWarmEmptyReply(settled: Settled): void {
  warmEmptyReply = settled;
  if (warmExpireTimer) clearTimeout(warmExpireTimer);
  warmExpireTimer = setTimeout(() => {
    if (warmEmptyReply !== settled) return;
    warmEmptyReply = null;
    warmExpireTimer = null;
    notifyWarmListeners();
  }, FRESH_TTL_MS);
  notifyWarmListeners();
}

function subscribeWarm(listener: () => void): () => void {
  warmListeners.add(listener);
  return () => {
    warmListeners.delete(listener);
  };
}

function getWarmSnapshot(): Settled | null {
  return warmEmptyReply;
}

/**
 * Warms the empty-query recent files batch on composer focus so the very first `@` press renders
 * without waiting for a round-trip. Never throws or toasts.
 */
export function warmFileSearch(): void {
  const bridge = window.desktop?.files;
  if (!bridge || !isWindowVisible() || warmingBridge === bridge) return;
  const cached = warmEmptyReply?.bridge === bridge ? warmEmptyReply : null;
  if (cached && performance.now() - cached.settledAt < WARM_STALE_MS) return;
  warmingBridge = bridge;
  void bridge
    .search({ query: '', limit: RECENT_LIMIT })
    .then((reply) => {
      if (reply.state === 'superseded') return;
      setWarmEmptyReply({
        bridge,
        settledAt: performance.now(),
        query: '',
        state: reply.state,
        reason: reply.reason,
        results: reply.results,
      });
    })
    .catch(() => undefined)
    .finally(() => {
      if (warmingBridge === bridge) warmingBridge = null;
    });
}

function unavailableReason(settled: Settled): Exclude<FileSearchOff, 'desktop'> {
  if (settled.state === 'failed') return 'failed';
  return settled.reason === 'retrying' ? 'retrying' : 'unsupported';
}

/** Whether the answer can still change without typing: the service is building its index. */
function settling(settled: Settled): boolean {
  return settled.state === 'indexing' || settled.reason === 'retrying';
}

/**
 * System file search for the `@` file group (contract F.2). Opening the panel searches right away
 * (0 ms) while keeping the window's recent cached batch visible until the fresh reply lands, so
 * the "Recently modified" section never flashes out and back in; subsequent keystrokes while open
 * debounce by 120 ms. The window owns one search channel whose result ids live for 10 minutes
 * (`FileSearchService`), so keeping fresh results across openings stays attachable.
 */
export function useFileSearch(live: boolean, query: string): FileSearchState {
  const bridge = window.desktop?.files;
  const [visible, setVisible] = useState(isWindowVisible);
  useEffect(() => {
    const sync = () => setVisible(isWindowVisible());
    const unlisten = onWindowVisible(sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      unlisten();
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  const warm = useSyncExternalStore(subscribeWarm, getWarmSnapshot, getWarmSnapshot);
  const [latest, setSettled] = useState<Settled | null>(null);
  const latestRef = useRef<Settled | null>(null);
  const [round, setRound] = useState(0);
  const sequence = useRef(0);
  const prevOpenQuery = useRef<{ live: boolean; query: string }>({ live: false, query });

  // Expire cached results before the service's 10-minute result-id TTL elapses.
  useEffect(() => {
    if (!latest) return;
    const remaining = Math.max(0, latest.settledAt + FRESH_TTL_MS - performance.now());
    const timer = setTimeout(() => {
      if (latestRef.current === latest) latestRef.current = null;
      setSettled((current) => (current === latest ? null : current));
    }, remaining);
    return () => clearTimeout(timer);
  }, [latest]);

  useEffect(() => {
    if (!live || !visible || !bridge) {
      prevOpenQuery.current = { live: false, query };
      return;
    }
    const typing = prevOpenQuery.current.live && prevOpenQuery.current.query !== query;
    prevOpenQuery.current = { live: true, query };
    const request = ++sequence.current;
    const run = () => {
      bridge.search({ query, limit: query ? MATCH_LIMIT : RECENT_LIMIT }).then(
        (reply) => {
          if (request !== sequence.current || reply.state === 'superseded') return;
          const next: Settled = {
            bridge,
            settledAt: performance.now(),
            query,
            state: reply.state,
            reason: reply.reason,
            results: reply.results,
          };
          latestRef.current = next;
          if (query === '') setWarmEmptyReply(next);
          setSettled(next);
        },
        () => {
          if (request !== sequence.current) return;
          const failed: Settled = {
            bridge,
            settledAt: performance.now(),
            query,
            state: 'failed',
            reason: undefined,
            results: [],
          };
          latestRef.current = failed;
          setSettled(failed);
        },
      );
    };
    if (!typing) {
      const cached =
        (latestRef.current?.bridge === bridge ? latestRef.current : null) ??
        (warmEmptyReply?.bridge === bridge ? warmEmptyReply : null);
      if (query === '' && cached && cached.query === '' && !settling(cached)) {
        const age = performance.now() - cached.settledAt;
        if (age < OPEN_REVALIDATE_MIN_MS) return;
        const timer = setTimeout(run, DEBOUNCE_MS);
        return () => clearTimeout(timer);
      }
      run();
      return;
    }
    const timer = setTimeout(run, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [live, visible, bridge, query, round]);

  const settled =
    (latest && latest.bridge === bridge ? latest : null) ??
    (bridge && warm?.bridge === bridge ? warm : null);

  // Each reply that is still settling arms the next round; typing, hiding, or closing cancels it.
  useEffect(() => {
    if (!live || !visible || !settled || settled.query !== query || !settling(settled)) return;
    const timer = setTimeout(() => setRound((value) => value + 1), REFRESH_MS);
    return () => clearTimeout(timer);
  }, [live, visible, settled, query]);

  if (!bridge) return { status: 'unavailable', reason: 'desktop' };
  if (!settled) return { status: 'loading' };
  const attach = (resultIds: string[]) => bridge.attach(resultIds);
  const { state } = settled;
  const found = state === 'ok' || state === 'partial' || state === 'indexing';
  if (settled.query === query) {
    if (!found) return { status: 'unavailable', reason: unavailableReason(settled) };
    const coverage = state === 'ok' ? 'complete' : state;
    return { status: 'ready', results: settled.results, coverage, attach };
  }
  // A backend that is off stays off between keystrokes; keep its reason instead of flickering.
  if (settled.state === 'unavailable')
    return { status: 'unavailable', reason: unavailableReason(settled) };
  const kept = found
    ? settled.results.flatMap((result) => {
        const match = matchFields(query, { name: result.name });
        return match ? [{ ...result, match: match.ranges.name }] : [];
      })
    : [];
  // A timeout belonged to the earlier query; an index still being built is still being built.
  const coverage = settled.state === 'indexing' ? 'indexing' : 'complete';
  return kept.length ? { status: 'ready', results: kept, coverage, attach } : { status: 'loading' };
}
