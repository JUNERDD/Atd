import { ScrollArea as Primitive } from 'radix-ui';
import { useCallback, useState, type ReactNode } from 'react';
import './scroll-area.css';

type Orientation = 'vertical' | 'horizontal';

/** Whether content lies past the start and past the end of the axis that scrolls. */
interface Overflow {
  start: boolean;
  end: boolean;
}

const FITS: Overflow = { start: false, end: false };

/** Scroll offsets within this many pixels of an edge count as at the edge. */
const EDGE_PX = 1;

function readOverflow(node: HTMLElement, orientation: Orientation): Overflow {
  const vertical = orientation === 'vertical';
  const position = vertical ? node.scrollTop : node.scrollLeft;
  const max = vertical
    ? node.scrollHeight - node.clientHeight
    : node.scrollWidth - node.clientWidth;
  if (max <= EDGE_PX) return FITS;
  return { start: position > EDGE_PX, end: position < max - EDGE_PX };
}

/**
 * Follows where a viewport's content continues: scrolling, and resizes of the viewport or of its
 * content (Radix wraps the children in one element), re-read it. The ref's cleanup stops watching
 * when the viewport goes away.
 */
function useOverflow(orientation: Orientation) {
  const [overflow, setOverflow] = useState<Overflow>(FITS);
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      const update = () => {
        const next = readOverflow(node, orientation);
        setOverflow((current) =>
          current.start === next.start && current.end === next.end ? current : next,
        );
      };
      update();
      const observer = new ResizeObserver(update);
      observer.observe(node);
      if (node.firstElementChild) observer.observe(node.firstElementChild);
      node.addEventListener('scroll', update, { passive: true });
      return () => {
        observer.disconnect();
        node.removeEventListener('scroll', update);
      };
    },
    [orientation],
  );
  return [ref, overflow] as const;
}

/**
 * The site's scrolling region, for any part of a page that scrolls on its own (a list in a
 * dialog, a sticky column, a wide code block or table). Radix keeps the native scrolling, touch
 * and keyboard included, and draws a thin half-lit bar at the region's edge while the pointer is
 * on it, as an overlay scroller; owners whose content reaches that edge leave the bar a lane
 * (scroll-area.css). Where content
 * continues past an edge, that edge fades, which also tells keyboard and touch readers who never
 * see the bar that there is more. Its root carries `scroll-area` and the
 * owner lays it out through its own container (scroll-area.css).
 */
export function ScrollArea({
  orientation = 'vertical',
  children,
}: {
  orientation?: Orientation;
  children: ReactNode;
}) {
  const [viewport, overflow] = useOverflow(orientation);
  return (
    <Primitive.Root
      className="scroll-area"
      data-orientation={orientation}
      data-more-before={overflow.start || undefined}
      data-more-after={overflow.end || undefined}
    >
      <Primitive.Viewport ref={viewport} className="scroll-area__viewport">
        {children}
      </Primitive.Viewport>
      <Primitive.Scrollbar className="scroll-area__bar" orientation={orientation}>
        <Primitive.Thumb className="scroll-area__thumb" />
      </Primitive.Scrollbar>
    </Primitive.Root>
  );
}
