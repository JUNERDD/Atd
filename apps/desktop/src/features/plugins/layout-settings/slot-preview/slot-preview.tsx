import { useRef, type ReactNode } from 'react';
import { MotionConfig } from 'motion/react';
import type { ContributionEntry, ContributionSlotId } from '@atd/agent-contracts';
import { PluginGlyph } from '../../plugin-glyph';
import { useBuiltinIdentity } from '../builtin-identity';
import { PanelHeaderPreview, SessionMenuPreview, TurnActionsPreview } from './place-previews';
import type { PreviewItem } from './preview-parts';
import { SlashPreview } from './slash-preview';
import { usePreviewFit } from './use-preview-fit';
import './slot-preview.css';

/**
 * Places that stand tall in the panel (a list or a menu), whose stage can go beside the card's
 * list in a wide card (slot-preview.css); the header, a bar across the panel, stays on top.
 */
const BESIDE: ReadonlySet<ContributionSlotId> = new Set([
  'slash',
  'turnActions',
  'itemMenu:session',
]);

/** The place a slot's entries show in, drawn from those entries; null for a slot with no picture. */
function place(slot: ContributionSlotId, items: readonly PreviewItem[]): ReactNode {
  switch (slot) {
    case 'slash':
      return <SlashPreview items={items} />;
    case 'turnActions':
      return <TurnActionsPreview items={items} />;
    case 'panelHeader':
      return <PanelHeaderPreview items={items} />;
    case 'itemMenu:session':
      return <SessionMenuPreview items={items} />;
    // Not on Interface layout (`SLOTS[slot].layoutPage` is false).
    case 'composerAttach':
    case 'turnSelection':
    case 'userMessage':
    case 'mention':
      return null;
  }
}

/**
 * The stage of a slot's card on Interface layout, above its list or, for a tall place in a wide
 * card, beside it: the place the slot's entries show in, as a slice
 * of the task panel with that place open (the `/` list over the composer, a turn's More menu, the
 * header, a task's menu), drawing the entries the layout shows in their order with the words and
 * icons the app uses. It answers what the rows below change: switching a row off takes its entry
 * out, dragging or moving a row moves it here too, and the row under the pointer or holding focus
 * lights its entry. A picture only, hidden from assistive technology (the list carries the same
 * entries) and inert, so nothing in it takes focus or a click. Beside the list, it draws the place
 * small enough to show all of it (`usePreviewFit`).
 */
export function SlotPreview({
  slot,
  entries,
  active,
}: {
  slot: ContributionSlotId;
  /** The entries the slot shows, in its order (hidden ones left out). */
  entries: readonly ContributionEntry[];
  /** The id of the entry whose row is pointed at or focused, if any. */
  active: string | null;
}) {
  const identity = useBuiltinIdentity();
  const stage = useRef<HTMLDivElement>(null);
  usePreviewFit(stage);
  const items = entries.map((entry): PreviewItem => {
    const lit = entry.id === active;
    if (entry.kind === 'command') {
      const icon = <PluginGlyph icon={entry.icon} name={entry.pluginName} />;
      return { id: entry.id, entry, icon, title: entry.title, active: lit };
    }
    const { icon, title } = identity(slot, entry.name);
    return { id: entry.id, entry, icon, title, active: lit };
  });
  const picture = place(slot, items);
  if (!picture) return null;
  return (
    <div
      ref={stage}
      className="layout-preview"
      data-beside={BESIDE.has(slot) || undefined}
      aria-hidden="true"
      inert
    >
      <MotionConfig reducedMotion="user">{picture}</MotionConfig>
    </div>
  );
}
