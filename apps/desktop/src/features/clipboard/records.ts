import { queryOptions } from '@tanstack/react-query';
import { prepareLiteralHighlights, type MatchRange } from '@atd/ui/lib/fuzzy-match';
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

export type FullClip = Clip & CallResult<'clips.content'>;

/** A command and the preview share a revision. Keep its identity with the body
 * so a pending read can never pair one record's text with another's metadata. */
export function contentQuery(item: Clip) {
  const { id, copiedAt } = item;
  return queryOptions({
    queryKey: ['clipboard-content', id, copiedAt] as const,
    queryFn: async (): Promise<FullClip> => ({
      ...item,
      ...(await clipboard().content({ id, copiedAt })),
    }),
    staleTime: Infinity,
    gcTime: 0,
    networkMode: 'always',
    meta: { errorToast: false },
  });
}

export function historyRows(
  pages: { offset: number; records: Clip[] }[],
  query: string,
  today: number,
  language: string,
  t: TFunction<'clipboard'>,
) {
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium' });
  const highlight = prepareLiteralHighlights(query);
  const indexById = new Map<string, number>();
  const rows = new Map<number, Row>();
  const records: Clip[] = [];
  for (const page of pages) {
    for (const [position, clip] of page.records.entries()) {
      const index = page.offset + position;
      const item =
        clip.kind === 'image'
          ? { ...clip, title: t('picture', { width: clip.width, height: clip.height }) }
          : clip;
      records.push(item);
      indexById.set(item.id, index);
      const group = item.pinned
        ? 'pinned'
        : query.trim()
          ? 'results'
          : item.copiedAt >= today
            ? 'today'
            : item.copiedAt >= yesterday.getTime()
              ? 'yesterday'
              : new Date(item.copiedAt).setHours(0, 0, 0, 0);
      const previous = rows.get(index - 1);
      const heading =
        index > 0 && (!previous || previous.group === group)
          ? null
          : typeof group === 'number'
            ? date.format(group)
            : t(group);
      rows.set(index, {
        item,
        group,
        heading,
        ranges: highlight(item.title),
      });
    }
  }
  return { rows, indexById, records };
}

export interface Row {
  item: Clip;
  group: string | number;
  heading: string | null;
  ranges: readonly MatchRange[] | undefined;
}
