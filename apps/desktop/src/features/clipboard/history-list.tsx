import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { HighlightedText } from '@atd/ui/components/highlighted-text';
import { Pin } from 'lucide-react';
import { ItemContextMenu } from '../../components/item-menu';
import { onWindowVisible } from '../../window-state';
import { useWarmPictures } from './picture-preview';
import { RecordIcon } from './record-icon';
import type { Clip, Row } from './records';

export function HistoryList({
  rows,
  index,
  siteIcons,
  choose,
  enter,
  menu,
}: {
  rows: Row[];
  index: number;
  siteIcons: boolean;
  choose: (id: string) => void;
  enter: (item: Clip) => void;
  menu: (item: Clip) => ReactNode;
}) {
  'use no memo';
  const viewport = useRef<HTMLDivElement>(null);
  const visible = useSyncExternalStore(
    onWindowVisible,
    () => document.documentElement.dataset.windowVisible === 'true',
  );
  // TanStack scrolls to offsets, so the browser's scroll-padding alone cannot
  // keep keyboard selection (including a group heading) clear of both fades.
  const [padding, setPadding] = useState({ start: 0, end: 0 });
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const resize = new ResizeObserver(() => {
      const style = getComputedStyle(node);
      const start = parseFloat(style.scrollPaddingTop);
      const end = parseFloat(style.scrollPaddingBottom);
      setPadding((old) => (old.start === start && old.end === end ? old : { start, end }));
    });
    resize.observe(node);
    // The overlay footer reserves space on the content wrapper, not the viewport.
    if (node.firstElementChild) resize.observe(node.firstElementChild, { box: 'border-box' });
    return () => resize.disconnect();
  }, []);
  // TanStack invalidates its measurements when the key extractor changes.
  const getItemKey = useCallback((i: number) => rows[i]?.item.id ?? i, [rows]);
  // oxlint-disable-next-line react/incompatible-library -- the mutable virtualizer is read on every scroll.
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => viewport.current,
    estimateSize: (i) => (rows[i]?.heading ? 64 : 34),
    getItemKey,
    gap: 4,
    overscan: 8,
    scrollPaddingStart: padding.start,
    scrollPaddingEnd: padding.end,
  });
  const virtualItems = list.getVirtualItems();
  useWarmPictures(
    rows,
    index,
    list.range?.startIndex ?? index,
    list.range?.endIndex ?? index,
    visible,
  );
  const selected = rows[index]?.item.id;
  useLayoutEffect(() => {
    if (selected) list.scrollToIndex(index, { align: 'auto' });
  }, [list, selected, index, padding]);

  return (
    <ScrollArea
      type="hover"
      scrollHideDelay={0}
      className="clip-history"
      viewportRef={viewport}
      viewportClassName="overlay-footer-fade"
      gutter="stable"
      barInset="flush"
      scrollShadow
    >
      <ul
        className="history-list"
        style={{ '--history-list-height': `${list.getTotalSize()}px` } as CSSProperties}
      >
        {virtualItems.map((v) => {
          const row = rows[v.index];
          if (!row) return null;
          const { item, heading, match } = row;
          return (
            <li
              key={v.key}
              className="history-list-item"
              data-index={v.index}
              aria-posinset={v.index + 1}
              aria-setsize={rows.length}
              style={{ '--history-row-y': `${v.start}px` } as CSSProperties}
            >
              {heading && <h3>{heading}</h3>}
              <ItemContextMenu menu={() => menu(item)}>
                <button
                  type="button"
                  className="history-row"
                  aria-pressed={index === v.index}
                  onMouseDown={(e) => {
                    if (e.button === 2 || e.ctrlKey) e.preventDefault();
                  }}
                  onClick={(e) => {
                    if (e.ctrlKey) return;
                    choose(item.id);
                    document.querySelector<HTMLInputElement>('[data-search]')?.focus();
                  }}
                  onDoubleClick={(e) => {
                    if (!e.ctrlKey) enter(item);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.metaKey) {
                      e.preventDefault();
                      if (!e.repeat) enter(item);
                    }
                  }}
                >
                  <RecordIcon item={item} visible={visible} siteIcons={siteIcons} />
                  <span className="min-w-0 flex-1 truncate" title={item.title}>
                    <HighlightedText text={item.title} ranges={match?.ranges.title} />
                  </span>
                  {item.pinned && <Pin className="size-3.5 shrink-0 text-muted-foreground" />}
                </button>
              </ItemContextMenu>
            </li>
          );
        })}
      </ul>
    </ScrollArea>
  );
}
