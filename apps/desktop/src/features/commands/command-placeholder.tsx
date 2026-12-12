import { Card } from '@atd/ui/components/card';
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia } from '@atd/ui/components/item';
import { Skeleton } from '@atd/ui/components/skeleton';
import {
  ItemsPlaceholder,
  LoadingPlaceholder,
  TextPlaceholder,
  type LineWidth,
} from '../../components/loading-placeholder';
import { SettingsHeadingPlaceholder } from '../settings/settings-heading-placeholder';

const TITLE_WIDTHS: readonly LineWidth[] = ['twoFifths', 'third', 'half'];
const DESCRIPTION_WIDTHS: readonly LineWidth[] = ['threeQuarters', 'twoThirds', 'fourFifths'];

/**
 * Pure inner shapes for the command list: the reorder hint line over `CommandRow`-shaped rows in
 * `.command-group`, `.command-management-row`, `.command-row-identity`, and `.command-row-controls`
 * so responsive wrap rules at 640px and 455px match 1:1. Wrap in `LoadingPlaceholder`.
 */
export function CommandListShapes({ count = 3 }: { count?: number }) {
  return (
    <div className="command-group">
      <TextPlaceholder size="xs" width="half" />
      <ItemGroup>
        {Array.from({ length: count }, (_, index) => (
          <Item key={index} asChild size="sm" variant="outline" className="command-management-row">
            <li>
              <div className="command-row-identity">
                <ItemMedia variant="icon">
                  <Skeleton className="size-4 rounded-md" />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <TextPlaceholder
                    slot="item-title"
                    width={TITLE_WIDTHS[index % TITLE_WIDTHS.length] ?? 'twoFifths'}
                  />
                  <TextPlaceholder
                    slot="item-description"
                    width={DESCRIPTION_WIDTHS[index % DESCRIPTION_WIDTHS.length] ?? 'threeQuarters'}
                  />
                </ItemContent>
              </div>
              <div className="command-row-controls">
                <div className="command-row-shortcut">
                  <Skeleton className="h-5 w-16 shrink-0 rounded-md" />
                </div>
                <ItemActions className="shrink-0">
                  <Skeleton className="size-7 shrink-0 rounded-2xl" />
                  <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
                  <Skeleton className="size-7 shrink-0 rounded-2xl" />
                </ItemActions>
              </div>
            </li>
          </Item>
        ))}
      </ItemGroup>
    </div>
  );
}

/** The command list while the agent snapshot loads, wrapped in `LoadingPlaceholder`. */
export function CommandListPlaceholder({ label, count = 3 }: { label: string; count?: number }) {
  return (
    <LoadingPlaceholder label={label}>
      <CommandListShapes count={count} />
    </LoadingPlaceholder>
  );
}

/**
 * Pure inner shapes for the command editor: sub-page heading, two-column name/description row,
 * `InstructionEditor` `min-h-24` box, a `SettingsGroup` card of rows, and `.editor-footer`.
 * Wrap in `LoadingPlaceholder` with `className="command-editor"`.
 */
export function CommandEditorShapes() {
  return (
    <>
      <SettingsHeadingPlaceholder subpage description={false} />
      <div className="editor-fields settings-groups -m-1 min-h-0 flex-1 overflow-hidden p-1">
        <div className="field-columns aligned-fields">
          <div className="settings-field">
            <TextPlaceholder width="quarter" className="w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
          <div className="settings-field">
            <TextPlaceholder width="third" className="w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        </div>
        <div className="settings-group">
          <div className="settings-group-header">
            <div className="settings-group-heading">
              <TextPlaceholder width="quarter" />
              <TextPlaceholder width="threeFifths" />
            </div>
          </div>
          <Skeleton className="min-h-24 w-full rounded-2xl" />
        </div>
        <div className="settings-group">
          <div className="settings-group-header">
            <div className="settings-group-heading">
              <TextPlaceholder width="third" />
              <TextPlaceholder width="half" />
            </div>
            <Skeleton className="h-8 w-24 shrink-0 rounded-2xl" />
          </div>
          <Card size="sm" className="settings-card">
            <ItemsPlaceholder count={2} size="sm" media="none" inCard />
          </Card>
        </div>
      </div>
      <div className="editor-footer">
        <Skeleton className="h-8 w-28 shrink-0 rounded-2xl" />
        <div>
          <Skeleton className="h-8 w-16 shrink-0 rounded-2xl" />
          <Skeleton className="h-8 w-24 shrink-0 rounded-2xl" />
        </div>
      </div>
    </>
  );
}

/**
 * The command editor while its CodeMirror chunk or initial command snapshot loads: `.command-editor`
 * activates the viewport-height flex contract (`settings.css`).
 */
export function CommandEditorPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label} className="command-editor">
      <CommandEditorShapes />
    </LoadingPlaceholder>
  );
}
