import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { holdOrder, type HomeSession } from './session-order';

/** An open menu of a card: its right-click trigger or its More button (`ItemContextMenu`, Radix). */
const OPEN_MENU = '[data-state="open"]';

/**
 * Keeps the cards where they are while the person is on the list: while the pointer is over it,
 * focus is inside it, or a card's menu is open, states update in place and new cards join at the
 * end; once none of that holds, the list sorts again. `listRef` goes on the element that holds
 * the cards and their scroll bar.
 */
export function useSessionOrder(sessions: HomeSession[]): {
  ordered: HomeSession[];
  listRef: (list: HTMLElement | null) => (() => void) | undefined;
} {
  const [held, setHeld] = useState<readonly string[] | null>(null);
  const shown = useRef(sessions);
  // Only events read it, after the commit that showed `sessions`.
  useLayoutEffect(() => {
    shown.current = sessions;
  });
  const listRef = useCallback((list: HTMLElement | null) => {
    if (!list) return undefined;
    let pointer = false;
    let timer = 0;
    // The order a hold keeps is the one on screen, which is the sorted one while nothing holds it.
    const hold = () => setHeld((current) => current ?? shown.current.map(({ task }) => task.id));
    const busy = () =>
      pointer || list.contains(document.activeElement) || list.querySelector(OPEN_MENU) !== null;
    // Focus leaves one card before it reaches the next, and a closing menu hands focus back to
    // its card: the list lets go only once those moves have settled and nothing holds it.
    const settle = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => (busy() ? hold() : setHeld(null)), 0);
    };
    const enter = () => {
      pointer = true;
      hold();
    };
    const leave = () => {
      pointer = false;
      settle();
    };
    list.addEventListener('pointerenter', enter);
    list.addEventListener('pointerleave', leave);
    list.addEventListener('focusin', hold);
    list.addEventListener('focusout', settle);
    // Menus open and close without focus or pointer events on the list, and a card that leaves
    // may take focus with it.
    const observer = new MutationObserver(settle);
    observer.observe(list, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-state'],
    });
    return () => {
      list.removeEventListener('pointerenter', enter);
      list.removeEventListener('pointerleave', leave);
      list.removeEventListener('focusin', hold);
      list.removeEventListener('focusout', settle);
      observer.disconnect();
      clearTimeout(timer);
      setHeld(null);
    };
  }, []);
  return { ordered: holdOrder(sessions, held), listRef };
}
