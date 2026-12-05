import { useId, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { GripVertical } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Reorder, useDragControls } from 'motion/react';
import type { ContributionEntry } from '@atd/agent-contracts';
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from '@atd/ui/components/item';
import { Switch } from '@atd/ui/components/switch';
import { useDragCursor } from '../../../components/use-drag-cursor';
import { PluginGlyph } from '../plugin-glyph';
import { PluginSourceBadge } from '../plugin-source';
import type { BuiltinIdentity } from './builtin-identity';
import { isMovable } from './layout-edits';
import './layout-entry-row.css';

/** The row's place's settle after a drag, as the command list's rows settle. */
const SETTLE = { type: 'spring', stiffness: 600, damping: 45 } as const;

/**
 * One entry of a slot on Interface layout (T8-B "Layout slot row"), on one line: its drag handle,
 * its icon, its title (with the plugin's badge for a plugin entry), and the switch that shows or
 * hides it. Every part centers on the row, and a hidden entry's icon and title dim beside its off
 * switch. A fixed built-in can neither move nor hide, so it has no handle (its column stays empty,
 * keeping icons and titles aligned) and no switch, only "Always shown" in the switch's place. The
 * handle drags the row (Motion `Reorder`), lifting it above the rows it passes, and ↑/↓ on it
 * move the row one place among the movable entries. The row reports when the pointer is over it
 * and when focus is inside it, so the slot's preview can light the entry where it shows.
 */
export function LayoutEntryRow({
  entry,
  builtin,
  shown,
  disabled,
  pending,
  hintId,
  handleRef,
  onShownChange,
  onMove,
  onDrop,
  onPointed,
  onFocused,
}: {
  entry: ContributionEntry;
  /** How the place names a built-in entry; null for a plugin entry. */
  builtin: BuiltinIdentity | null;
  shown: boolean;
  /** The setting cannot change at all (no snapshot, or no desktop bridge). */
  disabled: boolean;
  /** A save is in flight; further changes queue behind it (`useLayoutSetting`). */
  pending: boolean;
  /** The reorder hint the handles point at. */
  hintId: string;
  handleRef: (handle: HTMLButtonElement | null) => void;
  onShownChange: (shown: boolean) => void;
  onMove: (offset: number) => void;
  onDrop: () => void;
  /** The pointer entered (true) or left (false) the row. */
  onPointed: (pointed: boolean) => void;
  /** Focus moved into (true) or out of (false) the row. */
  onFocused: (focused: boolean) => void;
}) {
  const { t } = useTranslation('settings');
  const ids = useId();
  const drag = useDragControls();
  const [lifted, setLifted] = useState(false);
  useDragCursor(lifted);
  const movable = isMovable(entry);
  const title = builtin?.title ?? (entry.kind === 'command' ? entry.title : entry.name);
  const icon: ReactNode =
    entry.kind === 'command' ? (
      <PluginGlyph icon={entry.icon} name={entry.pluginName} />
    ) : (
      builtin?.icon
    );

  function startDrag(event: PointerEvent) {
    if (!movable || disabled || !event.isPrimary || event.button !== 0) return;
    drag.start(event);
  }
  function move(event: KeyboardEvent) {
    const offset = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (!offset || disabled) return;
    event.preventDefault();
    onMove(offset);
  }

  return (
    <Item
      asChild
      size="sm"
      className="settings-card-row layout-entry-row"
      data-hidden={!shown || undefined}
      data-lifted={lifted || undefined}
    >
      <Reorder.Item
        value={entry.id}
        dragListener={false}
        dragControls={drag}
        transition={SETTLE}
        onDragStart={() => setLifted(true)}
        onDragEnd={() => {
          setLifted(false);
          onDrop();
        }}
        onPointerEnter={() => onPointed(true)}
        onPointerLeave={() => onPointed(false)}
        onFocus={() => onFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) onFocused(false);
        }}
      >
        {movable ? (
          <button
            ref={handleRef}
            type="button"
            className="layout-entry-handle"
            aria-label={t('interfaceLayout.move', { name: title })}
            aria-describedby={hintId}
            aria-keyshortcuts="ArrowUp ArrowDown"
            aria-disabled={disabled || undefined}
            onPointerDown={startDrag}
            onKeyDown={move}
          >
            <GripVertical aria-hidden="true" />
          </button>
        ) : (
          <span aria-hidden="true" className="layout-entry-handle" />
        )}
        <ItemMedia variant="icon">{icon}</ItemMedia>
        <ItemContent className="layout-entry-label">
          <ItemTitle id={`${ids}-title`}>{title}</ItemTitle>
          {entry.kind === 'command' && (
            <PluginSourceBadge id={`${ids}-source`} name={entry.pluginName} />
          )}
        </ItemContent>
        <ItemActions className="ml-auto">
          {movable ? (
            <Switch
              aria-labelledby={`${ids}-title`}
              aria-describedby={entry.kind === 'command' ? `${ids}-source` : undefined}
              aria-busy={pending || undefined}
              checked={shown}
              disabled={disabled}
              onCheckedChange={onShownChange}
            />
          ) : (
            <span className="layout-entry-note">{t('interfaceLayout.alwaysShown')}</span>
          )}
        </ItemActions>
      </Reorder.Item>
    </Item>
  );
}
