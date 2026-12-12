import { CONTRIBUTION_SLOTS, SLOTS, type ContributionSlotId } from '@atd/agent-contracts';
import { Card } from '@atd/ui/components/card';
import { Item, ItemActions, ItemContent, ItemMedia } from '@atd/ui/components/item';
import { Skeleton } from '@atd/ui/components/skeleton';
import {
  LoadingPlaceholder,
  TextPlaceholder,
  type LineWidth,
} from '../../../components/loading-placeholder';
import './layout-entry-row.css';
import './slot-preview/slot-preview.css';

const LAYOUT_SLOTS: readonly ContributionSlotId[] = CONTRIBUTION_SLOTS.filter(
  (slot) => SLOTS[slot].layoutPage,
);

/** Matches `BESIDE` in `slot-preview.tsx` so wide cards put tall stages beside their row lists. */
const BESIDE_SLOTS: ReadonlySet<ContributionSlotId> = new Set([
  'slash',
  'turnActions',
  'itemMenu:session',
]);

const ROW_TITLE_WIDTHS: readonly LineWidth[] = ['twoFifths', 'third', 'half', 'threeFifths'];
const GROUP_TITLE_WIDTHS: readonly LineWidth[] = ['quarter', 'third', 'twoFifths', 'third'];
const GROUP_NOTE_WIDTHS: readonly LineWidth[] = [
  'twoThirds',
  'threeQuarters',
  'threeFifths',
  'twoThirds',
];

function pickWidth(widths: readonly LineWidth[], index: number): LineWidth {
  return widths[index % widths.length] ?? 'half';
}

function SlotPreviewPlaceholder({ slot }: { slot: ContributionSlotId }) {
  switch (slot) {
    case 'slash':
      return (
        <div className="layout-preview-panel" data-crop="bottom">
          <div className="flex flex-col gap-1.5 rounded-2xl bg-muted/40 p-2">
            <TextPlaceholder size="xs" width="quarter" />
            <div className="flex flex-col gap-2 py-1">
              <div className="flex items-center gap-2">
                <Skeleton className="size-4 shrink-0 rounded-md" />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <TextPlaceholder width="twoFifths" />
                  <TextPlaceholder size="xs" width="threeQuarters" />
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Skeleton className="size-4 shrink-0 rounded-md" />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <TextPlaceholder width="third" />
                  <TextPlaceholder size="xs" width="twoThirds" />
                </div>
              </div>
            </div>
          </div>
          <Skeleton className="h-10 w-full rounded-2xl" />
        </div>
      );
    case 'turnActions':
      return (
        <div className="layout-preview-panel" data-crop="middle">
          <div className="layout-preview-lines">
            <Skeleton className="h-2 w-full rounded-full" />
            <Skeleton className="h-2 w-2/5 rounded-full" />
          </div>
          <div className="flex items-center gap-1">
            <Skeleton className="size-7 rounded-2xl" />
            <Skeleton className="size-7 rounded-2xl" />
            <Skeleton className="size-7 rounded-2xl" />
            <Skeleton className="size-7 rounded-2xl" />
            <Skeleton className="size-7 rounded-2xl" />
          </div>
          <div className="ml-auto flex w-40 flex-col gap-1.5 rounded-2xl bg-muted/40 p-2">
            <TextPlaceholder width="threeQuarters" />
            <TextPlaceholder width="twoThirds" />
            <TextPlaceholder width="fourFifths" />
          </div>
        </div>
      );
    case 'panelHeader':
      return (
        <div className="layout-preview-panel" data-crop="top">
          <div className="layout-preview-header">
            <span className="layout-preview-window-controls">
              <span />
              <span />
              <span />
            </span>
            <Skeleton className="size-5 shrink-0 rounded-md" />
            <TextPlaceholder width="third" className="min-w-0 flex-1" />
            <div className="flex items-center gap-1">
              <Skeleton className="size-7 rounded-2xl" />
              <Skeleton className="size-7 rounded-2xl" />
              <Skeleton className="size-7 rounded-2xl" />
            </div>
          </div>
          <div className="layout-preview-lines">
            <Skeleton className="h-2 w-4/5 rounded-full" />
            <Skeleton className="h-2 w-2/5 rounded-full" />
          </div>
        </div>
      );
    case 'itemMenu:session':
      return (
        <div className="layout-preview-panel" data-crop="middle">
          <div className="layout-preview-task" data-open>
            <div className="layout-preview-lines">
              <Skeleton className="h-2 w-full rounded-full" />
              <Skeleton className="h-2 w-2/5 rounded-full" />
            </div>
            <Skeleton className="size-7 shrink-0 rounded-2xl" />
          </div>
          <div className="ml-auto flex w-40 flex-col gap-1.5 rounded-2xl bg-muted/40 p-2">
            <TextPlaceholder width="twoThirds" />
            <TextPlaceholder width="threeQuarters" />
            <TextPlaceholder width="half" />
          </div>
        </div>
      );
    case 'composerAttach':
    case 'turnSelection':
    case 'userMessage':
    case 'mention':
      return null;
  }
}

/**
 * Skeleton standing in for Interface layout's slot groups while contributions load: mirrors each
 * `LayoutSlotGroup` (heading + where note, preview stage beside or above the list at the same
 * container breakpoint, and one-line `LayoutEntryRow` rows sized from `SLOTS[slot].builtins`) so
 * cards and the trailing Restore button hold their vertical position.
 */
export function LayoutSlotsPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label} className="gap-6">
      {LAYOUT_SLOTS.map((slot, slotIndex) => {
        const beside = BESIDE_SLOTS.has(slot);
        const builtins = SLOTS[slot].builtins;
        return (
          <div key={slot} className="settings-shortcut-group layout-slot-group">
            <div className="flex flex-col gap-0.5">
              <TextPlaceholder width={pickWidth(GROUP_TITLE_WIDTHS, slotIndex)} />
              <TextPlaceholder width={pickWidth(GROUP_NOTE_WIDTHS, slotIndex)} />
            </div>
            <Card size="sm" className="settings-card layout-slot-card">
              <div className="layout-preview" data-beside={beside || undefined}>
                <SlotPreviewPlaceholder slot={slot} />
              </div>
              <ul className="layout-slot-list">
                {builtins.map((entry, rowIndex) => (
                  <Item
                    key={entry.name}
                    asChild
                    size="sm"
                    className="settings-card-row layout-entry-row"
                  >
                    <li>
                      <span className="layout-entry-handle">
                        {entry.hideable && <Skeleton className="size-4 rounded-md" />}
                      </span>
                      <ItemMedia variant="icon">
                        <Skeleton className="size-4 rounded-md" />
                      </ItemMedia>
                      <ItemContent className="layout-entry-label">
                        <TextPlaceholder
                          width={pickWidth(ROW_TITLE_WIDTHS, rowIndex)}
                          className="min-w-0 flex-1"
                        />
                      </ItemContent>
                      <ItemActions className="ml-auto">
                        {entry.hideable ? (
                          <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
                        ) : (
                          <Skeleton className="h-4 w-16 shrink-0 rounded-full" />
                        )}
                      </ItemActions>
                    </li>
                  </Item>
                ))}
              </ul>
            </Card>
          </div>
        );
      })}
    </LoadingPlaceholder>
  );
}
