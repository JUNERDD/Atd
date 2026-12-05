import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { SHIFT } from './preview-motion';

/** Room kept between the lit row and a clipped edge: the depth of that edge's fade. */
const REVEAL_MARGIN = 8;

/**
 * A list its place shows only part of (the `/` list, an open menu): cut to the height the place
 * gives it (slot-preview.css), a short one above the card's list so its rows stay in view in a
 * small window, or the list's own height beside it, and faded where rows continue past an edge.
 * At rest it shows its start; when the row lit from the card's list (`data-active`) is outside, it
 * slides to show it, as scrolling would, without scrolling anything (the preview is inert).
 */
export function PreviewClip({ children }: { children: ReactNode }) {
  const view = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  const [cut, setCut] = useState(false);
  // The room the place gives the list, which a stage beside the card's list changes with the
  // list's height.
  const [room, setRoom] = useState(0);

  useLayoutEffect(() => {
    const box = view.current;
    if (!box) return;
    const observer = new ResizeObserver(() => setRoom(box.clientHeight));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  // Measured whenever the rows render again (which is lit, how many, and their heights all follow
  // the entries the parent draws as `children`) or the room changes.
  useLayoutEffect(() => {
    const box = view.current;
    const content = list.current;
    if (!box || !content) return;
    const height = box.clientHeight;
    const most = Math.max(0, content.offsetHeight - height);
    const row = content.querySelector<HTMLElement>('[data-active]');
    let next = row ? Math.min(shift, most) : 0;
    if (row) {
      const top = row.offsetTop - REVEAL_MARGIN;
      const bottom = row.offsetTop + row.offsetHeight + REVEAL_MARGIN;
      if (top < next) next = Math.max(0, top);
      else if (bottom > next + height) next = Math.min(most, bottom - height);
    }
    setShift(next);
    setCut(next < most);
  }, [children, shift, room]);

  return (
    <div
      ref={view}
      className="layout-preview-clip"
      data-clip-start={shift > 0 || undefined}
      data-clip-end={cut || undefined}
    >
      <motion.div
        ref={list}
        className="layout-preview-clip-list"
        animate={{ y: -shift }}
        transition={SHIFT}
      >
        {children}
      </motion.div>
    </div>
  );
}
