import { useId, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { GripVertical } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Reorder, useDragControls } from 'motion/react';
import type { ContributionEntry } from '@atd/agent-contracts';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from '@atd/ui/components/item';
import { Switch } from '@atd/ui/components/switch';
import { PluginGlyph } from '../plugin-glyph';
import { PluginSourceBadge } from '../plugin-source';
import type { BuiltinIdentity } from './builtin-identity';
import { isMovable } from './layout-edits';

/** The row's place's settle after a drag, as the command list's rows settle. */
const SETTLE = { type: 'spring', stiffness: 600, damping: 45 } as const;

/**
 * One entry of a slot on Interface layout (T8-B "Layout slot row"): its drag handle, its icon,
 * its title over a meta line (Built-in or the plugin's badge, and Hidden), and the switch that
 * shows or hides it. A fixed built-in always shows, so its handle is faded and inert and its
 * switch stays on and disabled, keeping every row's columns aligned. The handle drags the row
 * (Motion `Reorder`), and ↑/↓ on it move the row one place among the movable entries.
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
}) {
  const { t } = useTranslation('settings');
  const ids = useId();
  const drag = useDragControls();
  const movable = isMovable(entry);
  const title = builtin?.title ?? (entry.kind === 'command' ? entry.title : entry.name);
  const icon: ReactNode =
    entry.kind === 'command' ? (
      <PluginGlyph icon={entry.icon} name={entry.pluginName} />
    ) : (
      builtin?.icon
    );
  let meta: ReactNode;
  if (entry.kind === 'command') {
    meta = (
      <>
        <PluginSourceBadge name={entry.pluginName} />
        {!shown && <span>{t('interfaceLayout.meta.hidden')}</span>}
      </>
    );
  } else if (!movable) meta = t('interfaceLayout.meta.alwaysShown');
  else meta = shown ? t('interfaceLayout.meta.builtin') : t('interfaceLayout.meta.builtinHidden');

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
    <Item asChild size="sm" className="settings-card-row">
      <Reorder.Item
        value={entry.id}
        dragListener={false}
        dragControls={drag}
        transition={SETTLE}
        onDragEnd={onDrop}
      >
        {movable ? (
          <button
            ref={handleRef}
            type="button"
            className="-ml-1 flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none active:cursor-grabbing [&_svg]:size-4"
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
          <span
            aria-hidden="true"
            className="-ml-1 flex size-6 shrink-0 items-center justify-center text-muted-foreground opacity-40 [&_svg]:size-4"
          >
            <GripVertical />
          </span>
        )}
        <ItemMedia variant="icon" className={shown ? undefined : 'opacity-50'}>
          {icon}
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle id={`${ids}-title`} className="whitespace-normal">
            {title}
          </ItemTitle>
          <ItemDescription
            id={`${ids}-meta`}
            className="flex flex-wrap items-center gap-x-1.5 gap-y-1 whitespace-normal"
          >
            {meta}
          </ItemDescription>
        </ItemContent>
        <ItemActions className="ml-auto">
          <Switch
            aria-labelledby={`${ids}-title`}
            aria-describedby={`${ids}-meta`}
            aria-busy={pending || undefined}
            checked={shown}
            disabled={disabled || !movable}
            onCheckedChange={onShownChange}
          />
        </ItemActions>
      </Reorder.Item>
    </Item>
  );
}
