import { prepareSearchField, rankByQuery } from '@atd/ui/lib/fuzzy-match';
import type { TFunction } from 'i18next';
import type { CallResult } from '../../native-bridge/client';

export type HistoryState = CallResult<'clips.state'>;
export type Clip = HistoryState['records'][number];
export const filters = ['all', 'text', 'link', 'image', 'color', 'code', 'file', 'pinned'] as const;
export type Filter = (typeof filters)[number];

export function binary(item: Clip) {
  return item.kind === 'file' || item.kind === 'image';
}

export function clipboard() {
  const bridge = window.desktop?.clipboard;
  if (!bridge) throw new Error('Missing history window');
  return bridge;
}

export function filePaths(item: Clip) {
  return item.filePaths ?? item.text.split('\n');
}

function title(item: Clip, t: TFunction<'clipboard'>) {
  if (item.kind === 'image') return t('picture', { width: item.width, height: item.height });
  if (item.kind === 'file')
    return filePaths(item)
      .map((path) => path.split('/').filter(Boolean).at(-1) ?? path)
      .join(', ');
  return item.text.trim().split('\n', 1)[0]?.slice(0, 240) ?? '';
}

type HistoryItem = Clip & { title: string };

// Even the archive's 2 MiB text budget can fit a very large number of tiny
// strings. Keep up to a title and body per row at the largest finite preset.
// Older uncached fields still participate in ranking and highlighting.
const MAX_PREPARED_FIELDS = 20_000;

/** Deltas preserve unchanged records by reference. A full snapshot can still
 * reuse the same search targets, including repeated names, titles and types. */
export function createHistoryIndex(t: TFunction<'clipboard'>) {
  const items = new WeakMap<Clip, HistoryItem>();
  const targets = new Map<string, ReturnType<typeof prepareSearchField>>();
  const types = t('type', { returnObjects: true });
  function project(item: Clip) {
    const cached = items.get(item);
    if (cached) return cached;
    const row = { ...item, title: title(item, t) };
    items.set(item, row);
    return row;
  }
  function prepare(value: string) {
    if (!value) return undefined;
    const cached = targets.get(value);
    if (cached) return cached;
    if (targets.size >= MAX_PREPARED_FIELDS) return value;
    const target = prepareSearchField(value);
    targets.set(value, target);
    return target;
  }
  function fields(item: HistoryItem) {
    return {
      title: prepare(item.title),
      text: prepare(item.text),
      source: prepare(item.source),
      type: prepare(types[item.kind]),
    };
  }
  function warm(rows: HistoryItem[]) {
    const live = new Set<string>();
    for (const item of rows) {
      live.add(item.title);
      live.add(item.text);
      live.add(item.source);
      live.add(types[item.kind]);
      if (live.size >= MAX_PREPARED_FIELDS) break;
    }
    for (const value of targets.keys()) {
      if (!live.delete(value)) targets.delete(value);
    }
    if (!live.size) return;

    // A search that beats the idle pass prepares its missing fields on demand.
    const pending = live.values();
    let handle: number;
    const idle = typeof window.requestIdleCallback === 'function';
    function schedule() {
      handle = idle
        ? window.requestIdleCallback(run, { timeout: 300 })
        : window.setTimeout(run, 16);
    }
    function run(deadline?: IdleDeadline) {
      const end = performance.now() + 3;
      do {
        const next = pending.next();
        if (next.done || targets.size >= MAX_PREPARED_FIELDS) return;
        prepare(next.value);
      } while (performance.now() < end && (!deadline || deadline.timeRemaining() > 0));
      schedule();
    }
    schedule();
    return () => (idle ? window.cancelIdleCallback(handle) : window.clearTimeout(handle));
  }
  return { project, fields, warm };
}

export function historyRows(
  items: HistoryItem[],
  fields: ReturnType<typeof createHistoryIndex>['fields'],
  filter: Filter,
  query: string,
  today: number,
  language: string,
  t: TFunction<'clipboard'>,
) {
  const filtered =
    filter === 'all'
      ? items
      : items.filter((item) => (filter === 'pinned' ? item.pinned : item.kind === filter));
  const found = rankByQuery(filtered, query, fields);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium' });
  const sorted = [...found.filter((r) => r.item.pinned), ...found.filter((r) => !r.item.pinned)];
  const searching = query.trim().length > 0;
  const indexById = new Map<string, number>();
  let previous: string | number | undefined;
  const rows = sorted.map((row, index) => {
    const item = row.item;
    indexById.set(item.id, index);
    const group = item.pinned
      ? 'pinned'
      : searching
        ? 'results'
        : item.copiedAt >= today
          ? 'today'
          : item.copiedAt >= +yesterday
            ? 'yesterday'
            : new Date(item.copiedAt).setHours(0, 0, 0, 0);
    const heading =
      previous === group ? null : typeof group === 'number' ? date.format(group) : t(group);
    previous = group;
    return { ...row, heading };
  });
  return { rows, indexById };
}
export type Row = ReturnType<typeof historyRows>['rows'][number];
