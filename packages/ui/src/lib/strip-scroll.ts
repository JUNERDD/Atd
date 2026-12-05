/** Which ends of a left-to-right horizontal scroller clip items. */
export interface StripEdges {
  start: boolean;
  end: boolean;
}

export function stripEdges(track: HTMLElement): StripEdges {
  return {
    start: track.scrollLeft > 1,
    end: track.scrollWidth - track.clientWidth - track.scrollLeft > 1,
  };
}

/** The scroll position that brings an item clear of the fades. The track is its offset parent. */
export function stripRevealLeft(track: HTMLElement, item: HTMLElement, clear: number): number {
  const max = track.scrollWidth - track.clientWidth;
  const start = item.offsetLeft - clear;
  const end = item.offsetLeft + item.offsetWidth + clear - track.clientWidth;
  let left = track.scrollLeft;
  if (start < left) left = start;
  else if (end > left) left = Math.min(end, start);
  return Math.max(0, Math.min(max, left));
}

/** Maps a mostly vertical wheel to sideways scrolling, leaving horizontal gestures native. */
export function scrollStripWheel(track: HTMLElement, event: WheelEvent): void {
  if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  const unit =
    event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? track.clientWidth
        : 1;
  const max = track.scrollWidth - track.clientWidth;
  const next = Math.max(0, Math.min(max, track.scrollLeft + event.deltaY * unit));
  // At an end the wheel goes on to whatever is behind the strip.
  if (Math.abs(next - track.scrollLeft) < 1) return;
  event.preventDefault();
  track.scrollLeft = next;
}

/** A chevron scrolls about one visible width, with overlap to keep the person's place. */
export function pageStrip(track: HTMLElement, direction: -1 | 1, smooth: boolean): void {
  track.scrollBy({
    left: direction * track.clientWidth * 0.8,
    behavior: smooth ? 'smooth' : 'auto',
  });
}
