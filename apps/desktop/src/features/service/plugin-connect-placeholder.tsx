import { Skeleton } from '@atd/ui/components/skeleton';
import { LoadingPlaceholder, TextPlaceholder } from '../../components/loading-placeholder';
import type { ConnectLoadingVariant } from './plugin-connect-session';
import './plugin-page-flow.css';

function ActionRowPlaceholder() {
  return (
    <div className="plugin-flow-row">
      <div className="min-w-0 flex-1">
        <TextPlaceholder width="third" />
        <TextPlaceholder size="xs" width="twoThirds" className="mt-0.5" />
      </div>
      <Skeleton className="h-7 w-24 shrink-0 rounded-2xl" />
    </div>
  );
}

function FormGroupPlaceholder() {
  return (
    <>
      <div className="plugin-flow-fields">
        <div className="settings-field">
          <div className="flex items-center justify-between gap-3">
            <TextPlaceholder width="twoFifths" className="min-w-0 flex-1" />
            <Skeleton className="h-3 w-14 shrink-0 rounded-full" />
          </div>
          <Skeleton className="h-8 w-full rounded-2xl" />
          <TextPlaceholder size="xs" width="threeQuarters" />
        </div>
      </div>
      <div className="plugin-flow-footer-row">
        <span className="flex h-4 items-center">
          <Skeleton className="h-3 w-28 rounded-full" />
        </span>
        <Skeleton className="h-7 w-24 shrink-0 rounded-2xl" />
      </div>
    </>
  );
}

/**
 * Geometry-matched placeholder for `PluginConnectSession` while preview, detail, or local
 * prerequisite checks load. Wrapped in `LoadingPlaceholder` so fast loads (<100ms) never flash
 * while slower loads fade in smoothly at the target card's height.
 */
export function ConnectLoadingPlaceholder({
  variant,
  label,
}: {
  variant: ConnectLoadingVariant;
  label: string;
}) {
  return (
    <LoadingPlaceholder label={label}>
      <div className="plugin-flow-group">
        {variant === 'form' ? (
          <FormGroupPlaceholder />
        ) : variant === 'review' ? (
          <>
            <ActionRowPlaceholder />
            <div className="plugin-flow-row">
              <TextPlaceholder size="xs" width="twoFifths" className="min-w-0 flex-1" />
              <Skeleton className="h-3 w-12 shrink-0 rounded-full" />
            </div>
            <div className="plugin-flow-row">
              <TextPlaceholder size="xs" width="half" className="min-w-0 flex-1" />
              <Skeleton className="h-3 w-16 shrink-0 rounded-full" />
            </div>
          </>
        ) : (
          <ActionRowPlaceholder />
        )}
      </div>
    </LoadingPlaceholder>
  );
}

/**
 * Reserves the 1-row borderless `.plugin-preinstall-list` while a catalog preview is actively
 * loading so `QuietSecurityNote` and `PluginMetadataFooter` stay anchored instead of jumping
 * downward when preview components resolve. Uses the same 100ms delayed fade without duplicating
 * the `aria-busy` live region owned by `ConnectLoadingPlaceholder`.
 */
export function PreinstallListPlaceholder() {
  return (
    <div className="loading-placeholder-delayed" aria-hidden>
      <div className="plugin-preinstall-list">
        <div className="plugin-preinstall-row">
          <span className="plugin-preinstall-kind flex items-center">
            <Skeleton className="h-3 w-12 rounded-full" />
          </span>
          <div className="plugin-preinstall-items items-center">
            <Skeleton className="h-3.5 w-24 rounded-full" />
            <Skeleton className="h-3.5 w-20 rounded-full" />
          </div>
        </div>
      </div>
    </div>
  );
}
