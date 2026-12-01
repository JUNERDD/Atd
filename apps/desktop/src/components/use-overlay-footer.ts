import { useCallback } from 'react';
import { keepOneLine } from './one-line-actions';

/**
 * Ref for a bottom action bar that floats over the surface's scrolling content (`.overlay-footer`).
 * Publishes the bar's measured height as `--overlay-footer-height` on the bar's parent so the
 * surface can reserve enough trailing space and fade the content behind the bar.
 */
export function useOverlayFooter<T extends HTMLElement>() {
  return useCallback((footer: T | null) => {
    const surface = footer?.parentElement;
    if (!footer || !surface) return;
    let previous = -1;
    const sync = (height: number) => {
      const rounded = Math.round(height);
      if (rounded === previous) return;
      previous = rounded;
      surface.style.setProperty('--overlay-footer-height', `${rounded}px`);
    };
    sync(footer.offsetHeight);
    let frame = 0;
    // Publishing on the ancestor can resize observed descendants. Batch that write into the
    // next frame, outside ResizeObserver delivery, and reuse the supplied layout measurement.
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.borderBoxSize[0];
      if (!box) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => sync(box.blockSize));
    });
    observer.observe(footer);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      surface.style.removeProperty('--overlay-footer-height');
    };
  }, []);
}

/**
 * `useOverlayFooter` for a bar of actions, which also stays one line (`keepOneLine`): its secondary
 * actions (`BarAction`) show their icons alone where it is short of room, rather than wrapping.
 */
export function useActionFooter<T extends HTMLElement>() {
  const overlay = useOverlayFooter<T>();
  return useCallback(
    (footer: T | null) => {
      if (!footer) return;
      const release = overlay(footer);
      const unfit = keepOneLine(footer);
      return () => {
        unfit();
        release?.();
      };
    },
    [overlay],
  );
}
