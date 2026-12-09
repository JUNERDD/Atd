import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia } from '@atd/ui/components/item';
import { Skeleton } from '@atd/ui/components/skeleton';
import {
  LoadingPlaceholder,
  TextPlaceholder,
  type LineWidth,
} from '../../components/loading-placeholder';
import { SettingsHeadingPlaceholder } from '../settings/settings-heading-placeholder';

const TITLE_WIDTHS: readonly LineWidth[] = ['twoFifths', 'third', 'half'];
const DESCRIPTION_WIDTHS: readonly LineWidth[] = ['threeQuarters', 'twoThirds', 'fourFifths'];
const META_WIDTHS: readonly LineWidth[] = ['third', 'twoFifths', 'half'];

/**
 * Pure inner shapes for the automations overview list: `AutomationRow`-shaped 3-line rows in
 * `.automation-row` and `.automation-row-identity` with Run, Switch and More controls so row
 * height and `@container settings (max-width: 455px)` wrap behavior match 1:1. Wrap in
 * `LoadingPlaceholder`.
 */
export function AutomationListShapes({ count = 3 }: { count?: number }) {
  return (
    <ItemGroup>
      {Array.from({ length: count }, (_, index) => (
        <Item key={index} asChild size="sm" variant="outline" className="automation-row">
          <li>
            <div className="automation-row-identity">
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
                <TextPlaceholder
                  size="xs"
                  width={META_WIDTHS[index % META_WIDTHS.length] ?? 'third'}
                />
              </ItemContent>
            </div>
            <ItemActions className="shrink-0">
              <Skeleton className="size-7 shrink-0 rounded-2xl" />
              <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
              <Skeleton className="size-7 shrink-0 rounded-2xl" />
            </ItemActions>
          </li>
        </Item>
      ))}
    </ItemGroup>
  );
}

/** The automations overview list while loading, wrapped in `LoadingPlaceholder`. */
export function AutomationListPlaceholder({ label, count = 3 }: { label: string; count?: number }) {
  return (
    <LoadingPlaceholder label={label}>
      <AutomationListShapes count={count} />
    </LoadingPlaceholder>
  );
}

/**
 * Pure inner shapes for an automation editor: sub-page heading, Name field, Trigger and Action
 * `SettingsGroup` blocks (including tabs and prompt height), and `.editor-footer`. Wrap in
 * `LoadingPlaceholder` with `className="command-editor automation-editor"`.
 */
export function AutomationEditorShapes() {
  return (
    <>
      <SettingsHeadingPlaceholder subpage description={false} />
      <div className="editor-fields settings-groups min-h-0 flex-1 overflow-hidden">
        <div className="settings-field">
          <TextPlaceholder width="quarter" />
          <Skeleton className="h-8 w-full" />
        </div>
        <div className="settings-group">
          <div className="settings-group-header">
            <div className="settings-group-heading">
              <TextPlaceholder width="quarter" />
              <TextPlaceholder width="threeFifths" />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-8 w-24 shrink-0 rounded-2xl" />
            <Skeleton className="h-8 w-24 shrink-0 rounded-2xl" />
            <Skeleton className="h-8 w-20 shrink-0 rounded-2xl" />
            <Skeleton className="h-8 w-28 shrink-0 rounded-2xl" />
          </div>
          <div className="field-columns">
            <div className="settings-field">
              <TextPlaceholder width="third" />
              <Skeleton className="h-8 w-full" />
            </div>
            <div className="settings-field">
              <TextPlaceholder width="third" />
              <Skeleton className="h-8 w-full" />
            </div>
          </div>
        </div>
        <div className="settings-group">
          <div className="settings-group-header">
            <div className="settings-group-heading">
              <TextPlaceholder width="quarter" />
              <TextPlaceholder width="half" />
            </div>
          </div>
          <Skeleton className="min-h-30 w-full rounded-2xl" />
        </div>
      </div>
      <div className="editor-footer">
        <div>
          <Skeleton className="h-8 w-28 shrink-0 rounded-2xl" />
          <Skeleton className="h-8 w-24 shrink-0 rounded-2xl" />
        </div>
        <div>
          <Skeleton className="h-8 w-16 shrink-0 rounded-2xl" />
          <Skeleton className="h-8 w-20 shrink-0 rounded-2xl" />
        </div>
      </div>
    </>
  );
}

/** An automation editor deep link opened before the automation list arrives. */
export function AutomationEditorPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label} className="command-editor automation-editor">
      <AutomationEditorShapes />
    </LoadingPlaceholder>
  );
}
