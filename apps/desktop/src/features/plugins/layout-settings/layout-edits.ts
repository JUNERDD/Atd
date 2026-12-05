import {
  SLOTS,
  type ContributionEntry,
  type ContributionSlotId,
  type LayoutSetting,
  type SlotContributions,
} from '@atd/agent-contracts';

/**
 * The `layout` setting as Interface layout edits it (T5-A "Layout setting"): pure steps from the
 * stored setting and the service's arranged entries to the next setting, which the page PATCHes
 * whole. Fixed built-ins ignore the setting, so no step touches them.
 */

/** Whether the user can hide or move `entry`: a hideable built-in or a plugin entry. */
export function isMovable(entry: ContributionEntry): boolean {
  return entry.kind === 'command' || entry.hideable;
}

/** Whether `entry` shows under `layout`: the user's own choice first, else what the service says. */
export function isShown(entry: ContributionEntry, layout: LayoutSetting): boolean {
  if (!isMovable(entry)) return true;
  const hidden = layout.hidden[entry.key];
  return hidden === undefined ? !entry.hidden : !hidden;
}

/** `layout` with the user's choice to show or hide the entry under `key`. */
export function withShown(layout: LayoutSetting, key: string, shown: boolean): LayoutSetting {
  return { ...layout, hidden: { ...layout.hidden, [key]: !shown } };
}

/**
 * `entries` (the service's arranged order) as `order` arranges them, the way the service does:
 * the movable entries it lists first, in its order, then the other movable ones as they were, each
 * in a movable entry's place; fixed entries keep theirs. Without an order they stay as they are.
 */
export function arranged(
  entries: readonly ContributionEntry[],
  order: readonly string[] | undefined,
): ContributionEntry[] {
  if (order === undefined) return [...entries];
  const movable = entries.filter(isMovable);
  const listed = order.flatMap((id) => movable.filter((entry) => entry.id === id));
  const queue = [...listed, ...movable.filter((entry) => !listed.includes(entry))];
  let next = 0;
  return entries.map((entry) => (isMovable(entry) ? (queue[next++] ?? entry) : entry));
}

/**
 * The movable entries' ids after a drag left `ids` (every entry's id in the dragged list's order):
 * fixed entries cannot move, so only the movable ones' relative order counts.
 */
export function movableOrder(
  entries: readonly ContributionEntry[],
  ids: readonly string[],
): string[] {
  const movable = new Set(entries.filter(isMovable).map((entry) => entry.id));
  return ids.filter((id) => movable.has(id));
}

/**
 * The movable entries' ids with the one at `id` moved `offset` places among them (−1 up, 1 down),
 * or null when it cannot move that way.
 */
export function movedBy(
  entries: readonly ContributionEntry[],
  id: string,
  offset: number,
): string[] | null {
  const ids = entries.filter(isMovable).map((entry) => entry.id);
  const from = ids.indexOf(id);
  const to = from + offset;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  ids.splice(to, 0, ...ids.splice(from, 1));
  return ids;
}

/** `layout` with `ids` as the user's order of `slot`'s movable entries. */
export function withOrder(
  layout: LayoutSetting,
  slot: ContributionSlotId,
  ids: readonly string[],
): LayoutSetting {
  return { ...layout, order: { ...layout.order, [slot]: [...ids] } };
}

/** The slots Interface layout lists, in the service's order. */
export function layoutPageSlots(slots: readonly SlotContributions[]): SlotContributions[] {
  return slots.filter(({ slot }) => SLOTS[slot].layoutPage);
}

/** How many of the listed slots' entries are hidden, and how many come from plugins. */
export function layoutCounts(
  slots: readonly SlotContributions[],
  layout: LayoutSetting,
): { hidden: number; plugins: number } {
  const entries = layoutPageSlots(slots).flatMap((slot) => slot.entries);
  return {
    hidden: entries.filter((entry) => !isShown(entry, layout)).length,
    plugins: entries.filter((entry) => entry.kind === 'command').length,
  };
}
