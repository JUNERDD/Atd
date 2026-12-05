import { useEffect, type RefObject } from 'react';

/**
 * Escape in an open pane of the panel overlay goes back (`close`), unless a control inside (a
 * menu, a field) used it first. Keys inside a surface's frame stay with its document.
 */
export function usePaneEscape(pane: RefObject<HTMLElement | null>, close: () => void): void {
  useEffect(() => {
    const element = pane.current;
    if (!element) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      close();
    };
    element.addEventListener('keydown', onKey);
    return () => element.removeEventListener('keydown', onKey);
  }, [pane, close]);
}
