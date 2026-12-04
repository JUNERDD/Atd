/**
 * How many of the `panelHeader` slot's plugin entries the task panel header shows inline at a
 * panel width (T8-B): three from 640px, two from 420px and none in a narrower panel, the rest
 * sharing one menu, so the header's own controls keep their places and the title keeps its room.
 * The header reads it at its window's width; Interface layout's preview at its panel slice's.
 */
const INLINE_CAPS = [
  [640, 3],
  [420, 2],
] as const;

/** The widths the cap changes at, as media queries on the panel's window. */
export const INLINE_CAP_QUERIES = INLINE_CAPS.map(([from]) => `(min-width: ${from}px)`);

/** How many plugin entries show inline in a panel `width` pixels wide. */
export function inlinePluginCap(width: number): number {
  return INLINE_CAPS.find(([from]) => width >= from)?.[1] ?? 0;
}
