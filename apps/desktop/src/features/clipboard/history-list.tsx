import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { HighlightedText } from '@atd/ui/components/highlighted-text';
import { Tooltip, TooltipContent, TooltipTrigger } from '@atd/ui/components/tooltip';
import { Pin } from 'lucide-react';
import { ItemContextMenu } from '../../components/item-menu';
import { useWarmPictures } from './picture-preview';
import { RecordIcon } from './record-icon';
import type { Clip, Row } from './records';

export function HistoryList({
  rows,
  count,
  visible,
  interactive,
  scope,
  setViewport,
  index,
  siteIcons,
  choose,
  enter,
  menu,
}: {
  rows: Map<number, Row>;
  count: number;
  visible: boolean;
  interactive: boolean;
  scope: { query: string; filter: string };
  setViewport: (position: number) => void;
  index: number;
  siteIcons: boolean;
  choose: (id: string) => void;
  enter: (item: Clip) => void;
  menu: (item: Clip) => ReactNode;
}) {
  'use no memo';
  const viewport = useRef<HTMLDivElement>(null);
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
  // Keep stable positions across page loads. Only a mounted row with a group
  // heading needs more than the standard height. Its menu belongs to the record.
  // oxlint-disable-next-line react/incompatible-library -- the mutable virtualizer is read on every scroll.
  const list = useVirtualizer({
    count,
    // The prewarmed page stays mounted. Release per-row measurements on hide.
    enabled: visible,
    getScrollElement: () => viewport.current,
    estimateSize: (i) => (i === 0 ? 64 : 34),
    gap: 4,
    overscan: 8,
    scrollPaddingStart: padding.start,
    scrollPaddingEnd: padding.end,
  });
  const virtualItems = list.getVirtualItems();
  const firstVisible = list.range?.startIndex ?? 0;
  useLayoutEffect(() => setViewport(firstVisible), [firstVisible, setViewport]);
  useWarmPictures(
    rows,
    index,
    list.range?.startIndex ?? index,
    list.range?.endIndex ?? index,
    visible,
  );
  const selected = rows.get(index)?.item.id;
  useLayoutEffect(() => {
    if (visible && index >= 0) list.scrollToIndex(index, { align: 'auto' });
  }, [list, visible, selected, index, padding, scope]);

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
        inert={!interactive}
        style={{ '--history-list-height': `${list.getTotalSize()}px` } as CSSProperties}
      >
        {virtualItems.map((v) => {
          const row = rows.get(v.index);
          if (!row)
            return (
              <li
                key={v.key}
                className="history-list-item history-page-gap"
                aria-hidden="true"
                style={
                  {
                    '--history-row-y': `${v.start}px`,
                    '--history-row-height': `${v.size}px`,
                  } as CSSProperties
                }
              />
            );
          const { item, heading } = row;
          return (
            <li
              key={v.key}
              ref={list.measureElement}
              className="history-list-item"
              data-index={v.index}
              aria-posinset={v.index + 1}
              aria-setsize={count}
              style={{ '--history-row-y': `${v.start}px` } as CSSProperties}
            >
              {heading && <h3>{heading}</h3>}
              <ItemContextMenu key={item.id} menu={() => menu(item)}>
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
                  <RecordTitle row={row} scrolling={list.isScrolling} />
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

function RecordTitle({ row: { item, ranges }, scrolling }: { row: Row; scrolling: boolean }) {
  const label = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <Tooltip
      delayDuration={300}
      disabled={scrolling}
      open={open}
      onOpenChange={(next) => {
        const node = label.current;
        setOpen(next && node !== null && node.scrollWidth > node.clientWidth);
      }}
    >
      <TooltipTrigger asChild>
        <span ref={label} className="min-w-0 flex-1 truncate">
          <HighlightedText text={item.title} ranges={ranges} />
        </span>
      </TooltipTrigger>
      {!scrolling && <TooltipContent>{item.title}</TooltipContent>}
    </Tooltip>
  );
}
