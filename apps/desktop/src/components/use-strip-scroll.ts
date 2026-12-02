import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';

/** How far a mouse moves with its button down before the press becomes a drag. */
const DRAG_PX = 5;
/** The share of the visible strip one ‹ › press scrolls: about a page, with some overlap. */
const PAGE_SHARE = 0.8;
/** The pixels one line of a line-based wheel scrolls. */
const LINE_PX = 16;
/** The stretch of a drag, before its release, whose pointer movement sets the glide's speed. */
const SAMPLE_MS = 90;
/** Release speeds (px/ms) below this end a drag where it is; above the cap they glide at the cap. */
const GLIDE_MIN = 0.1;
const GLIDE_MAX = 5;
/** The share of its speed a glide keeps per millisecond: it covers about 200ms of its release speed. */
const GLIDE_DECAY = 0.995;
/** A glide this slow (px/ms) has come to rest. */
const GLIDE_REST = 0.02;
/** The longest frame a glide steps at once, so a stalled frame never throws it to an end. */
const GLIDE_FRAME_MS = 64;

export interface StripScrollOptions {
  /**
   * How far an item the strip reveals stays from an edge of the scroller that fades: the fade's
   * full width (`--strip-fade` in strip-scroll.css), so a revealed item never sits under the fade
   * or ‹ ›.
   */
  clear: number;
  /**
   * A selector for the item the strip shows first, such as the selected tab: revealed at once when
   * the strip first has a width.
   */
  selected?: string;
  /**
   * Gets an item the keyboard focused back once its reveal has scrolled, while it still has focus,
   * since that scroll closes the item's tooltip like any scroll of its trigger.
   */
  onRevealed?: (item: HTMLElement) => void;
}

/** Which ends of the strip clip items, so they fade and show their ‹ or ›. */
export interface StripEdges {
  start: boolean;
  end: boolean;
}

/** What moves the strip besides a plain scroll: a mouse drag, or the glide that follows one. */
export type StripMotion = 'drag' | 'glide' | null;

const NO_EDGES: StripEdges = { start: false, end: false };

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The scroll position that brings `item` `clear` pixels clear of both edges, or the current one
 * when it already is; an item wider than the clear area shows its start. Items measure from the
 * track, which is their offset parent (strip-scroll.css).
 */
function clearLeft(track: HTMLElement, item: HTMLElement, clear: number): number {
  const max = track.scrollWidth - track.clientWidth;
  const start = item.offsetLeft - clear;
  const end = item.offsetLeft + item.offsetWidth + clear - track.clientWidth;
  let left = track.scrollLeft;
  if (start < left) left = start;
  else if (end > left) left = Math.min(end, start);
  return Math.max(0, Math.min(max, left));
}

/** A drag's pointer position (`clientX`) at an event's time. */
interface Sample {
  time: number;
  x: number;
}

/**
 * The scroll speed (px/ms) a drag hands its glide: the pointer's over the drag's last `SAMPLE_MS`
 * up to its release (`samples` ends with the release), reversed, since moving the pointer right
 * scrolls the strip back, and capped. A pointer held still before the release gives none.
 */
function releaseSpeed(samples: readonly Sample[]): number {
  const last = samples.at(-1);
  if (!last) return 0;
  const first = samples.find((sample) => sample.time >= last.time - SAMPLE_MS) ?? last;
  const elapsed = last.time - first.time;
  if (elapsed <= 0) return 0;
  return Math.max(-GLIDE_MAX, Math.min(GLIDE_MAX, -(last.x - first.x) / elapsed));
}

/**
 * A sideways strip of items, such as the launch row's command pills (launch-row.tsx) or a tab list
 * (tab-strip.tsx): a native scroller without a scrollbar whose clipped ends (`edges`) fade and show
 * ‹ › (`page` scrolls about one visible width, smoothly unless motion is reduced), which come and go
 * with an animation once the strip has shown its first edges (`settled`). A mostly
 * vertical wheel scrolls it sideways and leaves the page alone only while the strip can move; a
 * trackpad's sideways swipe stays native. A mouse drag past a few pixels scrolls it (`motion`
 * 'drag'); released moving, it glides on at the release speed and slows with friction until it
 * rests or reaches an end (`motion` 'glide'), unless motion is reduced. A press, the wheel, ‹ › or a
 * reveal stops the glide. The click that ends a drag and the click of a press that stops a glide
 * are swallowed, so neither runs the item under it; a keyboard click (`detail` 0) never is, and an
 * item that acts on the press itself waits for the click while the strip can scroll (tab-strip.tsx).
 * An item the keyboard focuses is scrolled clear of the fades at once, since a smooth reveal would
 * race the focus scroll WebKit and Chromium run next; an item a mouse click lands on glides clear,
 * since the fades may half cover it.
 */
export function useStripScroll({ clear, selected, onRevealed }: StripScrollOptions) {
  const [track, setTrack] = useState<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<StripEdges>(NO_EDGES);
  /**
   * Whether changes to `edges` animate (strip-scroll.css): not the ones the strip first shows with,
   * when it first has a width, so it opens with its fades and ‹ › in place; every one after that.
   */
  const [settled, setSettled] = useState(false);
  const [motion, setMotion] = useState<StripMotion>(null);
  const revealed = useEffectEvent((item: HTMLElement) => onRevealed?.(item));
  /** The running glide's next frame; 0 while none runs. */
  const glideFrame = useRef(0);

  /** Stops a running glide where it is; whether one was running. */
  const stopGlide = useCallback(() => {
    if (!glideFrame.current) return false;
    cancelAnimationFrame(glideFrame.current);
    glideFrame.current = 0;
    setMotion(null);
    return true;
  }, []);

  useEffect(() => {
    const row = content.current;
    if (!track || !row) return;
    /** An item the keyboard focused, until the scroll that revealed it has run. */
    let revealing: HTMLElement | null = null;
    let drag: { pointer: number; x: number; left: number; moved: boolean } | null = null;
    let samples: Sample[] = [];
    /** Set when a drag ends or a press stops a glide: the next mouse click is not an item's press. */
    let swallow = false;
    /** Whether the `selected` item has had its first reveal, once the strip had a width to show it. */
    let placed = false;

    /** Marks the clipped ends; `settle` unless these are the edges the strip first shows. */
    const mark = (settle = true) => {
      const start = track.scrollLeft > 1;
      const end = track.scrollWidth - track.clientWidth - track.scrollLeft > 1;
      setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
      if (settle) setSettled(true);
    };
    /** Glides from a release at `since` at `speed` (px/ms); the position is kept unrounded. */
    const glide = (speed: number, since: number) => {
      let position = track.scrollLeft;
      let velocity = speed;
      let last = since;
      const step = (now: number) => {
        const elapsed = Math.min(Math.max(now - last, 0), GLIDE_FRAME_MS);
        last = now;
        const max = track.scrollWidth - track.clientWidth;
        position = Math.max(0, Math.min(max, position + velocity * elapsed));
        track.scrollLeft = position;
        velocity *= GLIDE_DECAY ** elapsed;
        if (Math.abs(velocity) < GLIDE_REST || position <= 0 || position >= max) {
          glideFrame.current = 0;
          setMotion(null);
          return;
        }
        glideFrame.current = requestAnimationFrame(step);
      };
      glideFrame.current = requestAnimationFrame(step);
      setMotion('glide');
    };
    /** The item of the row that holds `target`, if any. */
    const itemOf = (target: EventTarget | null) => {
      let node = target instanceof Node ? target : null;
      while (node && node.parentNode !== row) node = node.parentNode;
      return node;
    };
    /** Brings `item` clear of the fades, at once or smoothly. */
    const reveal = (item: Node | null, smooth: boolean) => {
      if (!(item instanceof HTMLElement)) return;
      const left = clearLeft(track, item, clear);
      if (Math.abs(left - track.scrollLeft) < 1) return;
      if (smooth && !reducedMotion()) track.scrollTo({ left, behavior: 'smooth' });
      else track.scrollLeft = left;
    };
    const onScroll = () => {
      mark();
      if (revealing && revealing === document.activeElement) revealed(revealing);
      revealing = null;
    };
    const onFocusIn = (event: FocusEvent) => {
      const item = event.target;
      if (!(item instanceof HTMLElement) || !item.matches(':focus-visible')) return;
      stopGlide();
      const left = clearLeft(track, item, clear);
      if (Math.abs(left - track.scrollLeft) < 1) return;
      revealing = item;
      track.scrollLeft = left;
    };
    const onWheel = (event: WheelEvent) => {
      stopGlide();
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? LINE_PX
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? track.clientWidth
            : 1;
      const max = track.scrollWidth - track.clientWidth;
      const next = Math.max(0, Math.min(max, track.scrollLeft + event.deltaY * unit));
      // At an end (or with nothing to scroll) the wheel goes on to whatever is behind the strip.
      if (Math.abs(next - track.scrollLeft) < 1) return;
      event.preventDefault();
      track.scrollLeft = next;
    };
    const onPointerDown = (event: PointerEvent) => {
      swallow = stopGlide();
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      if (track.scrollWidth <= track.clientWidth) return;
      drag = { pointer: event.pointerId, x: event.clientX, left: track.scrollLeft, moved: false };
      samples = [{ time: event.timeStamp, x: event.clientX }];
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointer) return;
      const dx = event.clientX - drag.x;
      samples.push({ time: event.timeStamp, x: event.clientX });
      samples = samples.filter((sample) => sample.time >= event.timeStamp - SAMPLE_MS);
      if (!drag.moved) {
        if (Math.abs(dx) < DRAG_PX) return;
        drag.moved = true;
        track.setPointerCapture(event.pointerId);
        setMotion('drag');
      }
      track.scrollLeft = drag.left - dx;
    };
    const onPointerEnd = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointer) return;
      const { moved } = drag;
      drag = null;
      if (!moved) return;
      swallow = true;
      setMotion(null);
      if (event.type !== 'pointerup' || reducedMotion()) return;
      const speed = releaseSpeed([...samples, { time: event.timeStamp, x: event.clientX }]);
      if (Math.abs(speed) >= GLIDE_MIN) glide(speed, event.timeStamp);
    };
    const onClick = (event: MouseEvent) => {
      // A keyboard click (`detail` 0) is always a press, even right after a drag or a glide.
      if (swallow && event.detail > 0) {
        event.preventDefault();
        event.stopPropagation();
      } else if (event.detail > 0) {
        reveal(itemOf(event.target), true);
      }
      swallow = false;
    };

    // The strip's first width shows the selected item and marks the edges it then has, together
    // and in place; later resizes (the window, items that arrive or grow) mark edges that animate.
    const onResize = () => {
      const settle = placed;
      if (!placed && track.clientWidth > 0) {
        placed = true;
        reveal(selected ? row.querySelector(selected) : null, false);
      }
      mark(settle);
    };
    mark(false);
    const observer = new ResizeObserver(onResize);
    observer.observe(track);
    observer.observe(row);
    track.addEventListener('scroll', onScroll, { passive: true });
    track.addEventListener('focusin', onFocusIn);
    // Not React's `onWheel`, which is passive and so cannot keep the page from scrolling too.
    track.addEventListener('wheel', onWheel, { passive: false });
    track.addEventListener('pointerdown', onPointerDown);
    track.addEventListener('pointermove', onPointerMove);
    track.addEventListener('pointerup', onPointerEnd);
    track.addEventListener('pointercancel', onPointerEnd);
    track.addEventListener('lostpointercapture', onPointerEnd);
    // Capturing, so a swallowed click never reaches the item under it.
    track.addEventListener('click', onClick, { capture: true });
    return () => {
      observer.disconnect();
      track.removeEventListener('scroll', onScroll);
      track.removeEventListener('focusin', onFocusIn);
      track.removeEventListener('wheel', onWheel);
      track.removeEventListener('pointerdown', onPointerDown);
      track.removeEventListener('pointermove', onPointerMove);
      track.removeEventListener('pointerup', onPointerEnd);
      track.removeEventListener('pointercancel', onPointerEnd);
      track.removeEventListener('lostpointercapture', onPointerEnd);
      track.removeEventListener('click', onClick, { capture: true });
      stopGlide();
      setMotion(null);
    };
  }, [track, stopGlide, clear, selected]);

  const page = useCallback(
    (direction: -1 | 1) => {
      if (!track) return;
      stopGlide();
      track.scrollBy({
        left: direction * track.clientWidth * PAGE_SHARE,
        behavior: reducedMotion() ? 'auto' : 'smooth',
      });
    },
    [track, stopGlide],
  );

  return { track: setTrack, content, edges, settled, motion, page };
}
