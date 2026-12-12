import type { ReactNode } from 'react';
import { Skeleton } from '@atd/ui/components/skeleton';
import { cn } from '@atd/ui/lib/utils';
import { TextPlaceholder } from '../../components/loading-placeholder';

/**
 * A `SettingsHeading` while its page loads, in the heading's own classes. An overview shows only
 * its description (its title is visually hidden: the breadcrumb names the section); a sub-page
 * shows its title at the 24/32 heading line, and a description under it when it has one.
 * `overview` adds the `.settings-overview-heading` bottom spacing, `toolbar` renders the default
 * two-button `.settings-overview-toolbar`, and `toolbarSlot` renders section-matched toolbar
 * controls (e.g. search field, tabs, filter, or primary button) inside `.settings-overview-toolbar`.
 */
export function SettingsHeadingPlaceholder({
  subpage = false,
  description = true,
  overview = false,
  toolbar = false,
  toolbarSlot,
}: {
  subpage?: boolean;
  description?: boolean;
  overview?: boolean;
  toolbar?: boolean;
  toolbarSlot?: ReactNode;
}) {
  const hasToolbar = toolbar || toolbarSlot !== undefined;
  return (
    <div
      className={cn(
        'settings-page-heading',
        (overview || toolbarSlot !== undefined) && 'settings-overview-heading',
      )}
    >
      <div className="settings-section-heading">
        {subpage && <TextPlaceholder size="heading" width="third" />}
        {description && <TextPlaceholder width="threeFifths" />}
      </div>
      {hasToolbar && (
        <div className="settings-overview-toolbar">
          {toolbarSlot ?? (
            <>
              <Skeleton className="h-8 w-20 shrink-0 rounded-2xl" />
              <Skeleton className="h-8 w-24 shrink-0 rounded-2xl" />
            </>
          )}
        </div>
      )}
    </div>
  );
}
