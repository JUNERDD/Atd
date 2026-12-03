import { useEffect } from 'react';
import './drag-cursor.css';

/**
 * Shows the grabbing cursor over the whole page while `dragging`. Motion follows a drag through
 * window listeners, so the element under the pointer keeps changing as the hand drifts off a
 * small grip or the lifted row trails it; left to each element's own cursor, it flickered between
 * the grab hand and the arrow. Pass the drag's own start-to-release state (Motion's `onDragStart`
 * to `onDragEnd`), not a lift that lasts until the row is back in its slot.
 */
export function useDragCursor(dragging: boolean) {
  useEffect(() => {
    if (!dragging) return;
    const root = document.documentElement;
    root.dataset.dragCursor = '';
    return () => {
      delete root.dataset.dragCursor;
    };
  }, [dragging]);
}
