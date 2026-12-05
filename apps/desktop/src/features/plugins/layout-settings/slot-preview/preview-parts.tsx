import type { ReactNode, Ref } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { ContributionEntry } from '@atd/agent-contracts';
import { PluginSourceBadge } from '../../plugin-source';
import { PreviewClip } from './preview-clip';
import { ITEM_MOTION } from './preview-motion';

/**
 * The pieces every place preview on Interface layout is drawn from (slot-preview.css): the slice
 * of the task panel it sits in, a menu with its rows and rules, and the placeholder lines that
 * stand for content (an answer, a task's title) the preview has none of. Menus and rows copy the
 * look of the shared `DropdownMenuContent` / `DropdownMenuItem` without their behavior: a preview
 * is a picture, so nothing in it opens, focuses or scrolls the page.
 */

/** A shown entry of the slot as its place draws it. */
export interface PreviewItem {
  /** The entry's id, which the preview animates the entry by. */
  id: string;
  entry: ContributionEntry;
  icon: ReactNode;
  title: string;
  /** The pointer or focus is on the entry's row in the list below, so the place lights it. */
  active: boolean;
}

/**
 * Entries that come and go: a hidden entry leaves the flow at once, so the others close the gap
 * while it fades.
 */
export function PreviewItems({ children }: { children: ReactNode }) {
  return (
    <AnimatePresence initial={false} mode="popLayout">
      {children}
    </AnimatePresence>
  );
}

/**
 * The part of the task panel the place sits in, cropped by the stage: its top (the header), its
 * bottom (the composer) or a stretch of its middle (a conversation, the task list).
 */
export function PreviewPanel({
  crop,
  ref,
  children,
}: {
  crop: 'top' | 'middle' | 'bottom';
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  return (
    <div ref={ref} className="layout-preview-panel" data-crop={crop}>
      {children}
    </div>
  );
}

/** A line of text the preview stands in for, at one of three lengths. */
export function PreviewLine({ length }: { length: 'full' | 'long' | 'short' }) {
  return <span className="layout-preview-line" data-length={length} />;
}

/**
 * The glass behind a surface whose rows come, go and move while it shows: a childless layer under
 * the content (`glass-host`, as `PopoverContent material="backdrop"`), since system glass keeps
 * drawing changed child layers at their old places.
 */
export function PreviewGlass() {
  return <span className="layout-preview-glass surface-glass" />;
}

/**
 * An open menu on its line, at the start or the end of the panel: its glass and its rows, the
 * first few in view (`PreviewClip`).
 */
export function PreviewMenu({ align, children }: { align: 'start' | 'end'; children: ReactNode }) {
  return (
    <div className="layout-preview-menu-line" data-align={align}>
      <div className="layout-preview-menu glass-host">
        <PreviewGlass />
        <PreviewClip>{children}</PreviewClip>
      </div>
    </div>
  );
}

/**
 * A menu row: the entry's icon and title, with its plugin's source badge for a plugin entry, as
 * `PluginMenuItem` draws it; lit like a highlighted row while its row below is.
 */
export function PreviewMenuItem({
  item,
  destructive = false,
}: {
  item: PreviewItem;
  destructive?: boolean;
}) {
  return (
    <motion.div
      {...ITEM_MOTION}
      className="layout-preview-menu-item"
      data-active={item.active || undefined}
      data-variant={destructive ? 'destructive' : undefined}
    >
      {item.icon}
      <span className="layout-preview-menu-title">{item.title}</span>
      {item.entry.kind === 'command' && (
        <PluginSourceBadge name={item.entry.pluginName} className="ml-auto" />
      )}
    </motion.div>
  );
}

/** The rule between a menu's groups. */
export function PreviewSeparator() {
  return <motion.div {...ITEM_MOTION} className="layout-preview-menu-separator" />;
}
