import type { PostParams } from '../native-bridge/client';
import { hoverBounds, visibleRow } from './menu-hover';

type Row = NonNullable<PostParams<'window.menuHover'>['menu']>['rows'][number];
type Mask = NonNullable<Row['mask']>;
type Bounds = ReturnType<typeof hoverBounds>;
type Stop = { y: number; alpha: number };
interface Clip {
  rect: DOMRect;
  fades: Stop[][];
  covers: Mask['cutouts'];
}

function opacity(stops: Stop[], y: number) {
  let previous: Stop | undefined;
  for (const stop of stops) {
    if (y <= stop.y) {
      if (!previous) return stop.alpha;
      const progress = (y - previous.y) / (stop.y - previous.y);
      return previous.alpha + (stop.alpha - previous.alpha) * progress;
    }
    previous = stop;
  }
  return previous?.alpha ?? 1;
}

// Mirror the ScrollArea masks, including the overlay footer. Scroll padding
// protects keyboard navigation and is not a clip or a pointer exclusion.
function clip(parent: HTMLElement, outer: Clip, observed: Set<HTMLElement>): Clip {
  const style = getComputedStyle(parent);
  const x = style.overflowX !== 'visible';
  const y = style.overflowY !== 'visible';
  if (!x && !y) return outer;
  const box = parent.getBoundingClientRect();
  const left = x ? Math.max(box.left, outer.rect.left) : outer.rect.left;
  const right = x ? Math.min(box.right, outer.rect.right) : outer.rect.right;
  const top = y ? Math.max(box.top, outer.rect.top) : outer.rect.top;
  const bottom = y ? Math.min(box.bottom, outer.rect.bottom) : outer.rect.bottom;
  const rect = new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
  const fades = [...outer.fades];
  let covers = outer.covers;
  const value = (key: string) => parseFloat(style.getPropertyValue(key)) || 0;
  const shadow = value('--scroll-shadow-size');
  if (parent.dataset.topScroll && shadow) {
    const start = box.top + value('--scroll-shadow-inset');
    fades.push([
      { y: start, alpha: 0 },
      { y: start + shadow, alpha: 1 },
    ]);
  }
  if (parent.classList.contains('overlay-footer-fade')) {
    const height = value('--overlay-footer-height');
    const end = box.bottom - height;
    fades.push([
      { y: end - value('--overlay-fade-size'), alpha: 1 },
      { y: end, alpha: value('--overlay-fade-start') },
      { y: end + height / 2, alpha: value('--overlay-fade-mid') },
      { y: box.bottom, alpha: 0 },
    ]);
    covers = [];
    for (const cover of document.querySelectorAll<HTMLElement>('.overlay-footer > *')) {
      observed.add(cover);
      const { x, y, width, height, radius } = hoverBounds(cover);
      if (width && height) covers.push({ x, y, width, height, radius });
    }
  } else if (parent.dataset.bottomScroll && shadow) {
    fades.push([
      { y: box.bottom - shadow, alpha: 1 },
      { y: box.bottom, alpha: 0 },
    ]);
  }
  return { rect, fades, covers };
}

/** Measure each ancestor once per snapshot. A clipped row participates in the
 * same pointer map as its neighbors, including through a fast scroll-edge reversal. */
export function clipboardHoverClip(observed: Set<HTMLElement>) {
  const panel: Clip = { rect: new DOMRect(0, 0, innerWidth, innerHeight), fades: [], covers: [] };
  const clips = new Map<HTMLElement, Clip>();
  function bounds(parent: HTMLElement | null): Clip {
    if (!parent || parent === document.body) return panel;
    const cached = clips.get(parent);
    if (cached) return cached;
    observed.add(parent);
    const result = clip(parent, bounds(parent.parentElement), observed);
    clips.set(parent, result);
    return result;
  }

  return (item: HTMLElement, box: Bounds): Row | null => {
    const { rect, fades, covers } = bounds(item.parentElement);
    const y = Math.max(rect.top, box.y);
    const end = Math.min(rect.bottom, box.y + box.height);
    const row = {
      ...box,
      y,
      height: end - y,
      above: Math.min(box.above, y - rect.top, end - y),
      below: Math.min(box.below, rect.bottom - end, end - y),
    };
    if (!visibleRow(row, rect)) return null;
    const cropTop = y - box.y;
    const cropBottom = box.y + box.height - end;
    const cutouts = covers.filter(
      (c) => c.x < row.x + row.width && c.x + c.width > row.x && c.y < end && c.y + c.height > y,
    );
    if (cutouts.some((cover) => !visibleRow({ ...cover, above: 0, below: 0 }, panel.rect)))
      return null;
    const positions = new Set([y, end]);
    for (const fade of fades) {
      for (const stop of fade) if (stop.y > y && stop.y < end) positions.add(stop.y);
    }
    const stops = [...positions]
      .sort((a, b) => a - b)
      .map((point) => ({
        at: (point - y) / row.height,
        alpha: fades.reduce((alpha, fade) => alpha * opacity(fade, point), 1),
      }));
    if (!cropTop && !cropBottom && !cutouts.length && stops.every((s) => s.alpha === 1)) return row;
    return { ...row, mask: { cropTop, cropBottom, stops, cutouts } };
  };
}
