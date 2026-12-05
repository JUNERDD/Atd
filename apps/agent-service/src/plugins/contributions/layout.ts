import {
  builtinEntryId,
  isBuiltinEntry,
  isContributionSlot,
  layoutKey,
  parseLayoutKey,
  SLOTS,
  type ContributionSlotId,
  type LayoutSetting,
  type SlotEntryId,
} from '@atd/agent-contracts';
import type { PluginDiagnostic } from '@atd/plugin-kit';
import type { PluginView } from '../host.js';

/**
 * Hiding and ordering of contribution slots (D10, T5.5). Each slot's default order is its
 * built-ins with plugin entries at the slot's `pluginIndex`, in catalog order. Enabled plugins'
 * `layout` proposals apply beneath the user's `layout` setting: the first plugin to order a slot
 * owns its order and the first to hide or place an entry decides it (the kit's `layout`
 * conflicts name the losers), plugins may hide only hideable built-ins, and the user's order and
 * show/hide choices replace theirs. Fixed built-ins never move or hide.
 */

/** What one enabled plugin's layout still decides once resolution settled its conflicts. */
export interface PluginLayoutClaim {
  pluginId: string;
  order: ReadonlyMap<ContributionSlotId, readonly string[]>;
  hide: ReadonlySet<string>;
}

/** The enabled plugins' layout claims, in catalog order, without the parts they lost. */
export function pluginLayoutClaims(view: PluginView): PluginLayoutClaim[] {
  const claims: PluginLayoutClaim[] = [];
  for (const resolved of view.catalog.plugins) {
    if (!resolved.enabled) continue;
    const layout = view.installed.find((plugin) => plugin.id === resolved.id)?.plugin.atd?.layout;
    if (layout === undefined) continue;
    const lost = new Set(
      view.catalog.conflicts
        .filter((conflict) => conflict.effect === 'layout' && conflict.pluginId === resolved.id)
        .map((conflict) => conflict.subject),
    );
    const order = new Map<ContributionSlotId, readonly string[]>();
    for (const [slot, entries] of Object.entries(layout.order))
      if (isContributionSlot(slot) && !lost.has(slot)) order.set(slot, entries);
    claims.push({
      pluginId: resolved.id,
      order,
      hide: new Set(layout.hide.filter((key) => !lost.has(key))),
    });
  }
  return claims;
}

/** One entry of a slot in its default order. */
export interface SlotDefault {
  id: SlotEntryId;
  /** A fixed built-in: always shown, where it is. */
  fixed: boolean;
}

export interface ArrangedSlot {
  entries: { id: SlotEntryId; hidden: boolean }[];
  arrangedBy?: string;
  customized: boolean;
}

/** `slot`'s entries in the order and with the visibility its plugins and the user chose. */
export function arrangeSlot(
  slot: ContributionSlotId,
  defaults: readonly SlotDefault[],
  claims: readonly PluginLayoutClaim[],
  user: LayoutSetting,
): ArrangedSlot {
  const plugins = user.pluginDefaults ? claims : [];
  const userOrder = user.order[slot];
  const owner = plugins.find((claim) => claim.order.has(slot));
  const wanted = userOrder ?? owner?.order.get(slot) ?? [];
  const movable = defaults.filter((entry) => !entry.fixed);
  const movableIds = new Set(movable.map((entry) => entry.id));
  const first = [...new Set(wanted)].filter((id) => movableIds.has(id));
  const placed = new Set(first);
  const ordered = [...first, ...movable.map((entry) => entry.id).filter((id) => !placed.has(id))];
  let next = 0;
  const entries = defaults.map((entry) => {
    const id = entry.fixed ? entry.id : (ordered[next++] ?? entry.id);
    const key = layoutKey(slot, id);
    const own = entry.fixed ? false : user.hidden[key];
    const byPlugin =
      isBuiltinEntry(id) && !entry.fixed && plugins.some((claim) => claim.hide.has(key));
    return { id, hidden: own ?? byPlugin };
  });
  const customized =
    userOrder !== undefined ||
    Object.keys(user.hidden).some((key) => parseLayoutKey(key)?.slot === slot);
  return {
    entries,
    ...(userOrder === undefined && owner !== undefined ? { arrangedBy: owner.pluginId } : {}),
    customized,
  };
}

/** The built-ins of `slot` as default entries. */
export function builtinDefaults(slot: ContributionSlotId): SlotDefault[] {
  return SLOTS[slot].builtins.map((builtin) => ({
    id: builtinEntryId(builtin.name),
    fixed: !builtin.hideable,
  }));
}

function layoutProblem(message: string): PluginDiagnostic {
  return { level: 'warning', code: 'invalid-manifest', message };
}

/** What in `pluginId`'s `layout` Atd cannot apply, for its plugin page. */
export function layoutDiagnostics(view: PluginView, pluginId: string): PluginDiagnostic[] {
  const layout = view.installed.find((plugin) => plugin.id === pluginId)?.plugin.atd?.layout;
  if (layout === undefined) return [];
  const problems: PluginDiagnostic[] = [];
  const builtin = (slot: ContributionSlotId, entry: string) =>
    SLOTS[slot].builtins.find((candidate) => builtinEntryId(candidate.name) === entry);
  for (const [slot, entries] of Object.entries(layout.order)) {
    if (!isContributionSlot(slot)) {
      problems.push(layoutProblem(`The layout orders "${slot}", which is not a slot Atd has.`));
      continue;
    }
    for (const entry of entries) {
      if (!isBuiltinEntry(entry)) continue;
      const found = builtin(slot, entry);
      if (found === undefined)
        problems.push(
          layoutProblem(`The layout orders "${entry}", which "${slot}" does not have.`),
        );
      else if (!found.hideable)
        problems.push(
          layoutProblem(`The layout orders "${entry}" in "${slot}", which stays where it is.`),
        );
    }
  }
  for (const key of layout.hide) {
    const parsed = parseLayoutKey(key);
    const found =
      parsed && isBuiltinEntry(parsed.entry) ? builtin(parsed.slot, parsed.entry) : undefined;
    if (found === undefined)
      problems.push(
        layoutProblem(`The layout hides "${key}", which is not a built-in entry of a slot.`),
      );
    else if (!found.hideable)
      problems.push(layoutProblem(`The layout hides "${key}", which is always shown.`));
  }
  return problems;
}
