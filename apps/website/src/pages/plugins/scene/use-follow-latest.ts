import { useEffect, useRef } from 'react';
import { allowsMotion } from '../../../motion/reveal';

/**
 * Keeps a conversation's latest step in view, as Atd's transcript follows new output: the panel
 * stays at its own height, and the list scrolls down to each step as its entrance starts. Without
 * motion the list shows its end, where the animated scene comes to rest. Attach the returned ref
 * to the scrolling list, positioned so its steps' offsets are measured from it; `active` is false
 * where the list never scrolls, as in a compact preview.
 */
export function useFollowLatest<T extends HTMLElement>(active: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const list = ref.current;
    if (!active || !list) return;
    if (!allowsMotion()) {
      list.scrollTop = list.scrollHeight;
      return;
    }
    const follow = (event: AnimationEvent) => {
      const step = event.target;
      // Steps are the list's children; an animation inside a step is not an entrance.
      if (!(step instanceof HTMLElement) || step.parentElement !== list) return;
      const end = parseFloat(getComputedStyle(list).paddingBlockEnd) || 0;
      const top = step.offsetTop + step.offsetHeight + end - list.clientHeight;
      if (top > list.scrollTop) list.scrollTo({ top, behavior: 'smooth' });
    };
    list.addEventListener('animationstart', follow);
    return () => list.removeEventListener('animationstart', follow);
  }, [active]);
  return ref;
}
