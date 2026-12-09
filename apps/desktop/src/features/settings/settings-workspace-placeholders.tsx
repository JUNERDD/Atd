import { Skeleton } from '@atd/ui/components/skeleton';
import { ListCardGridPlaceholder } from '../../components/list-card';
import {
  FieldsPlaceholder,
  LoadingPlaceholder,
  TextPlaceholder,
} from '../../components/loading-placeholder';
import { AppDetailBodyShapes } from '../apps/app-detail-placeholder';
import {
  AutomationEditorShapes,
  AutomationListShapes,
} from '../automations/automation-placeholder';
import '../automations/automations.css';
import { CommandEditorShapes, CommandListShapes } from '../commands/command-placeholder';
import '../commands/commands.css';
import { MemoryPageShapes } from '../memory/memory-page-placeholder';
import '../memory/memory.css';
import {
  ExtensionDetailFieldsPlaceholder,
  ExtensionOpsPlaceholder,
  MarketplaceShelfPlaceholder,
} from '../service/extension-placeholders';
import '../service/plugin-page-flow.css';
import { SettingsHeadingPlaceholder } from './settings-heading-placeholder';
import type { SettingsPlaceholderHint } from './settings-placeholder-hint';

/**
 * Matches `CommandSettings`: `.command-overview` viewport-locked list (heading + search + New
 * command button over `CommandListShapes`), or `.command-editor` when opening a command deep link.
 */
export function CommandsSectionPlaceholder({
  label,
  hint,
}: {
  label: string;
  hint?: SettingsPlaceholderHint | undefined;
}) {
  if (hint === 'editor') {
    return (
      <LoadingPlaceholder label={label} className="command-editor">
        <CommandEditorShapes />
      </LoadingPlaceholder>
    );
  }
  return (
    <LoadingPlaceholder label={label} className="command-settings command-overview">
      <SettingsHeadingPlaceholder
        toolbarSlot={
          <>
            <Skeleton className="settings-search-field h-8 rounded-2xl" />
            <Skeleton className="h-8 w-32 shrink-0 rounded-2xl" />
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        <CommandListShapes />
      </div>
    </LoadingPlaceholder>
  );
}

/**
 * Matches `AutomationSettings` (`AutomationOverview`): `.automation-overview` viewport-locked list
 * (heading + search + New automation button over `AutomationListShapes`), or `.automation-editor`
 * when opening an automation deep link.
 */
export function AutomationsSectionPlaceholder({
  label,
  hint,
}: {
  label: string;
  hint?: SettingsPlaceholderHint | undefined;
}) {
  if (hint === 'editor') {
    return (
      <LoadingPlaceholder label={label} className="command-editor automation-editor">
        <AutomationEditorShapes />
      </LoadingPlaceholder>
    );
  }
  return (
    <LoadingPlaceholder label={label} className="automation-settings automation-overview">
      <SettingsHeadingPlaceholder
        toolbarSlot={
          <>
            <Skeleton className="settings-search-field h-8 rounded-2xl" />
            <Skeleton className="h-8 w-36 shrink-0 rounded-2xl" />
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        <AutomationListShapes count={3} />
      </div>
    </LoadingPlaceholder>
  );
}

/**
 * Matches `MemorySettings` (`MemoryOverview`): `.memory-settings` viewport-locked layout with
 * heading + search + Add menu, 5-group tab strip, 4-card ringed `ListCardGridPlaceholder`, and the
 * floating learning footer, or `MemoryPageShapes` when opening a memory unit deep link.
 */
export function MemorySectionPlaceholder({
  label,
  hint,
}: {
  label: string;
  hint?: SettingsPlaceholderHint | undefined;
}) {
  if (hint === 'editor') {
    return (
      <LoadingPlaceholder label={label} className="command-editor">
        <MemoryPageShapes />
      </LoadingPlaceholder>
    );
  }
  return (
    <LoadingPlaceholder label={label} className="memory-settings">
      <SettingsHeadingPlaceholder
        toolbarSlot={
          <>
            <Skeleton className="settings-search-field h-8 rounded-2xl" />
            <Skeleton className="h-8 w-20 shrink-0 rounded-2xl" />
          </>
        }
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
        <Skeleton className="h-8 w-88 max-w-full shrink-0 rounded-2xl" />
        <div className="-m-1 min-h-0 flex-1 overflow-hidden p-1">
          <ListCardGridPlaceholder count={4} media="ring" detail actions="switch-more" />
        </div>
      </div>
      <div className="editor-footer">
        <div>
          <Skeleton className="h-8 w-36 shrink-0 rounded-2xl" />
          <Skeleton className="h-8 w-32 shrink-0 rounded-2xl" />
        </div>
      </div>
    </LoadingPlaceholder>
  );
}

/**
 * Matches `ServiceSettings` (`ExtensionOverview`): defaults to Explore mode (heading + Explore /
 * Installed tabs + search + Filter + Add toolbar over featured `MarketplaceShelfPlaceholder`
 * shelves). Deep-link hints select the Installed Apps ops list, App detail hero, Plugin detail
 * sub-page, or full-width `ExtensionPage` (install preview / item detail).
 */
export function ExtensionsSectionPlaceholder({
  label,
  hint,
}: {
  label: string;
  hint?: SettingsPlaceholderHint | undefined;
}) {
  if (hint === 'app-detail') {
    return (
      <LoadingPlaceholder label={label} className="app-settings">
        <div className="app-detail">
          <div className="-m-1 flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-hidden p-1">
            <AppDetailBodyShapes />
          </div>
        </div>
      </LoadingPlaceholder>
    );
  }
  if (hint === 'extension-page') {
    return (
      <LoadingPlaceholder label={label} className="settings-editor extension-page">
        <SettingsHeadingPlaceholder subpage />
        <div className="extension-page-body min-h-0 flex-1 overflow-hidden">
          <ExtensionDetailFieldsPlaceholder count={4} />
          <FieldsPlaceholder count={2} />
        </div>
        <div className="editor-footer">
          <Skeleton className="h-8 w-28 shrink-0 rounded-2xl" />
          <div>
            <Skeleton className="h-8 w-20 shrink-0 rounded-2xl" />
            <Skeleton className="h-8 w-24 shrink-0 rounded-2xl" />
          </div>
        </div>
      </LoadingPlaceholder>
    );
  }
  if (hint === 'plugin-detail') {
    return (
      <LoadingPlaceholder label={label} className="settings-editor extension-page plugin-subpage">
        <div className="plugin-page-flow min-h-0 flex-1 overflow-hidden">
          <div className="plugin-identity-header">
            <div className="plugin-identity-main">
              <Skeleton className="size-10 shrink-0 rounded-xl" />
              <div className="plugin-identity-copy">
                <TextPlaceholder size="title" width="third" />
                <TextPlaceholder width="threeQuarters" />
              </div>
            </div>
            <div className="plugin-identity-trailing">
              <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
              <Skeleton className="size-7 shrink-0 rounded-2xl" />
            </div>
          </div>
          <div className="plugin-flow-group">
            <div className="plugin-flow-row">
              <div className="min-w-0 flex-1">
                <TextPlaceholder size="xs" width="quarter" />
                <TextPlaceholder width="twoFifths" className="mt-0.5" />
              </div>
              <Skeleton className="h-6 w-20 shrink-0 rounded-xl" />
            </div>
            <div className="plugin-flow-row">
              <div className="min-w-0 flex-1">
                <TextPlaceholder width="third" />
                <TextPlaceholder size="xs" width="twoThirds" className="mt-0.5" />
              </div>
              <Skeleton className="h-4 w-14 shrink-0 rounded-full" />
            </div>
            <div className="plugin-flow-row">
              <div className="min-w-0 flex-1">
                <TextPlaceholder width="twoFifths" />
                <TextPlaceholder size="xs" width="half" className="mt-0.5" />
              </div>
              <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
            </div>
          </div>
          <div className="plugin-meta-footer">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <TextPlaceholder size="xs" width="full" className="w-56" />
              <Skeleton className="h-4 w-24 shrink-0 rounded-full" />
            </div>
          </div>
        </div>
      </LoadingPlaceholder>
    );
  }
  return (
    <LoadingPlaceholder label={label} className="settings-extension-settings">
      <SettingsHeadingPlaceholder
        toolbarSlot={
          <>
            <Skeleton className="h-8 w-36 shrink-0 rounded-2xl" />
            <Skeleton className="settings-search-field h-8 rounded-2xl" />
            <Skeleton className="h-8 w-20 shrink-0 rounded-2xl" />
            <Skeleton className="h-8 w-18 shrink-0 rounded-2xl" />
          </>
        }
      />
      <div className="settings-extension-body overflow-hidden">
        <div className="flex min-w-0 flex-col gap-6">
          {hint === 'installed-apps' ? (
            <ExtensionOpsPlaceholder count={4} />
          ) : (
            <MarketplaceShelfPlaceholder showTitle />
          )}
        </div>
      </div>
    </LoadingPlaceholder>
  );
}
