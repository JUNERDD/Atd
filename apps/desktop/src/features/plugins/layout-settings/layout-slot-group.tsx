import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MotionConfig, Reorder } from 'motion/react';
import type { ContributionSlotId, SlotContributions } from '@atd/agent-contracts';
import { Card } from '@atd/ui/components/card';
import { useBuiltinIdentity } from './builtin-identity';
import { arranged, isShown, movableOrder, movedBy, withOrder, withShown } from './layout-edits';
import { LayoutEntryRow } from './layout-entry-row';
import type { LayoutSettingState } from './use-layout-setting';

/** The group title of each slot Interface layout lists. */
function useSlotTitle(): (slot: ContributionSlotId) => string {
  const { t } = useTranslation('settings');
  return (slot) => {
    switch (slot) {
      case 'slash':
        return t('interfaceLayout.groups.slash');
      case 'turnActions':
        return t('interfaceLayout.groups.turnActions');
      case 'panelHeader':
        return t('interfaceLayout.groups.panelHeader');
      case 'itemMenu:session':
        return t('interfaceLayout.groups.sessionMenu');
      // Not on the page (`SLOTS[slot].layoutPage` is false).
      case 'composerAttach':
      case 'turnSelection':
      case 'userMessage':
      case 'mention':
        return slot;
    }
  };
}

/**
 * One slot on Interface layout: its title and hidden count over a card of its entries in the
 * order the slot shows them. A row's switch shows or hides it; its handle drags it, and the order
 * saves on the drop, or ↑/↓ on the focused handle move it one place and save at once, which a
 * live region announces. Fixed built-ins keep their places: the order saved is the movable
 * entries' alone, and the service puts fixed ones back where they belong.
 */
export function LayoutSlotGroup({
  contributions: { slot, entries },
  layout,
}: {
  contributions: SlotContributions;
  layout: LayoutSettingState;
}) {
  const { t } = useTranslation('settings');
  const title = useSlotTitle()(slot);
  const identity = useBuiltinIdentity();
  const ids = useId();
  const [dragged, setDragged] = useState<string[] | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const handles = useRef(new Map<string, HTMLButtonElement>());
  const shown = arranged(entries, layout.value.order[slot]);
  const rows = dragged ? dragged.flatMap((id) => shown.filter((entry) => entry.id === id)) : shown;
  const hidden = shown.filter((entry) => !isShown(entry, layout.value)).length;
  const disabled = layout.unavailable;

  function drop() {
    if (!dragged) return;
    setDragged(null);
    const order = movableOrder(shown, dragged);
    const before = movableOrder(
      shown,
      shown.map((entry) => entry.id),
    );
    if (order.join('\n') !== before.join('\n')) layout.save(withOrder(layout.value, slot, order));
  }
  function move(id: string, name: string, offset: number) {
    const order = movedBy(shown, id, offset);
    if (!order) return;
    layout.save(withOrder(layout.value, slot, order));
    setAnnouncement(
      t('interfaceLayout.moved', {
        name,
        position: order.indexOf(id) + 1,
        count: order.length,
      }),
    );
    // React moves the row's node to reorder the list, which can drop its handle's focus.
    requestAnimationFrame(() => handles.current.get(id)?.focus());
  }

  return (
    <section className="settings-shortcut-group" aria-labelledby={`${ids}-title`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id={`${ids}-title`} className="settings-section-title">
          {title}
        </h3>
        {hidden > 0 && (
          <span className="text-xs text-muted-foreground">
            {t('interfaceLayout.hiddenCount', { count: hidden })}
          </span>
        )}
      </div>
      <p id={`${ids}-hint`} className="sr-only">
        {t('interfaceLayout.reorderHint')}
      </p>
      <Card size="sm" className="settings-card">
        <MotionConfig reducedMotion="user">
          {/* The reorder group is the card's list itself (a `ul` of the rows' `li`s) with nothing
              between it and the card, so the rows sit flush and each hairline centres between
              two rows; an ItemGroup inside a wrapper would keep its gap. */}
          <Reorder.Group
            axis="y"
            aria-labelledby={`${ids}-title`}
            values={rows.map((entry) => entry.id)}
            onReorder={(order: string[]) => {
              if (!disabled) setDragged(order);
            }}
          >
            {rows.map((entry) => {
              const builtin = entry.kind === 'builtin' ? identity(slot, entry.name) : null;
              const name = builtin?.title ?? (entry.kind === 'command' ? entry.title : '');
              return (
                <LayoutEntryRow
                  key={entry.id}
                  entry={entry}
                  builtin={builtin}
                  shown={isShown(entry, layout.value)}
                  disabled={disabled}
                  pending={layout.pending}
                  hintId={`${ids}-hint`}
                  handleRef={(handle) => {
                    if (handle) handles.current.set(entry.id, handle);
                    else handles.current.delete(entry.id);
                  }}
                  onShownChange={(next) => layout.save(withShown(layout.value, entry.key, next))}
                  onMove={(offset) => move(entry.id, name, offset)}
                  onDrop={drop}
                />
              );
            })}
          </Reorder.Group>
        </MotionConfig>
      </Card>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </section>
  );
}
