import { Skeleton } from '@atd/ui/components/skeleton';
import { LoadingPlaceholder, TextPlaceholder } from '../../components/loading-placeholder';
import { ExtensionDetailFieldsPlaceholder } from '../service/extension-placeholders';
import { SettingsHeadingPlaceholder } from '../settings/settings-heading-placeholder';

/**
 * Pure inner shapes for a memory unit sub-page: sub-page heading, `MemoryFacts`, two-column
 * Name/Type row, Description, Activation select + note, 8-row body textarea + note, and
 * `.editor-footer`. Wrap in `LoadingPlaceholder` with `className="command-editor"`.
 */
export function MemoryPageShapes() {
  return (
    <>
      <SettingsHeadingPlaceholder subpage description={false} />
      <div className="editor-fields min-h-0 flex-1 overflow-hidden">
        <ExtensionDetailFieldsPlaceholder count={3} />
        <div className="field-columns aligned-fields">
          <div className="settings-field">
            <TextPlaceholder width="quarter" className="w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
          <div className="settings-field">
            <TextPlaceholder width="quarter" className="w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        </div>
        <div className="settings-field">
          <TextPlaceholder width="quarter" />
          <Skeleton className="h-8 w-full" />
        </div>
        <div className="field-columns aligned-fields">
          <div className="settings-field">
            <TextPlaceholder width="third" className="w-full" />
            <div className="settings-field">
              <Skeleton className="h-8 w-full" />
              <TextPlaceholder width="threeQuarters" />
            </div>
          </div>
        </div>
        <div className="settings-field">
          <TextPlaceholder width="quarter" />
          <Skeleton className="h-44 w-full rounded-2xl" />
          <TextPlaceholder width="threeFifths" />
        </div>
      </div>
      <div className="editor-footer">
        <Skeleton className="h-8 w-20 shrink-0 rounded-2xl" />
        <div>
          <Skeleton className="h-8 w-16 shrink-0 rounded-2xl" />
          <Skeleton className="h-8 w-16 shrink-0 rounded-2xl" />
        </div>
      </div>
    </>
  );
}

/** A memory unit sub-page opened via deep link before the memory snapshot arrives. */
export function MemoryPagePlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label} className="command-editor">
      <MemoryPageShapes />
    </LoadingPlaceholder>
  );
}
