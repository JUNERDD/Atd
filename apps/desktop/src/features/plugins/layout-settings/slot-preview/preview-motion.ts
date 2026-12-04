/** How the place previews on Interface layout move (preview-parts.tsx). */

/** How an entry settles into a new place, as the dragged row does (layout-entry-row.tsx). */
const SETTLE = { type: 'spring', stiffness: 600, damping: 45 } as const;

/** An entry's motion: it slides to its new place, and fades in when shown or out when hidden. */
export const ITEM_MOTION = {
  layout: 'position',
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { layout: SETTLE, opacity: { duration: 0.12 } },
} as const;

/** The shift of a clipped list that brings its lit entry into view. */
export const SHIFT = SETTLE;
