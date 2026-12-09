import { Suspense, type ReactNode } from 'react';
import { Skeleton } from '@atd/ui/components/skeleton';
import { ListCardGridPlaceholder } from '../../components/list-card';
import {
  FieldsPlaceholder,
  LoadingPlaceholder,
  TextPlaceholder,
  type LineWidth,
} from '../../components/loading-placeholder';
import '../apps/apps.css';

const HISTORY_TITLE_WIDTHS: readonly LineWidth[] = [
  'threeFifths',
  'half',
  'twoThirds',
  'twoFifths',
];
const HISTORY_META_WIDTHS: readonly LineWidth[] = ['third', 'quarter', 'twoFifths', 'third'];

/** Matches `TaskHistory`: search + view trigger, filter tabs, section title, and `.task-row` rows. */
function HistorySectionPlaceholder({ label }: { label: string }) {
  return (
    <section className="panel-content task-history">
      <LoadingPlaceholder label={label} className="min-h-0 flex-1">
        <div className="flex items-center gap-2 pb-3">
          <Skeleton className="h-8 min-w-0 flex-1 rounded-2xl" />
          <Skeleton className="size-7 shrink-0 rounded-2xl" />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <Skeleton className="h-8 w-full max-w-md shrink-0 rounded-2xl" />
          <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-hidden">
            <div className="history-section-title">
              <TextPlaceholder size="xs" width="quarter" />
            </div>
            {HISTORY_TITLE_WIDTHS.map((width, index) => (
              <div key={index} className="history-row">
                <div className="task-row flex min-w-0 border border-transparent">
                  <div className="task-row-head">
                    <div className="task-row-heading">
                      <TextPlaceholder width={width} className="flex-1" />
                    </div>
                    <span className="task-row-time flex h-4 items-center">
                      <Skeleton className="h-2.5 w-10 rounded-full" />
                    </span>
                  </div>
                  <div className="task-row-meta">
                    <TextPlaceholder
                      size="xs"
                      width={HISTORY_META_WIDTHS[index] ?? 'third'}
                      className="flex-1"
                    />
                  </div>
                </div>
                <span className="size-7 shrink-0" aria-hidden />
              </div>
            ))}
          </div>
        </div>
      </LoadingPlaceholder>
    </section>
  );
}

/** Matches `AppsView`: 44px top header bar + `.apps-view-grid` 4-card placeholder. */
function AppsSectionPlaceholder({ label }: { label: string }) {
  return (
    <section className="panel-content task-history">
      <LoadingPlaceholder label={label} className="min-h-0 flex-1">
        <div className="flex items-center justify-end gap-2 pb-3">
          <Skeleton className="h-8 w-28 shrink-0 rounded-2xl" />
        </div>
        <div className="apps-view-scroll min-h-0 flex-1 overflow-hidden">
          <div className="apps-view-body">
            <ListCardGridPlaceholder className="apps-view-grid" count={4} actions="icons-3" />
          </div>
        </div>
      </LoadingPlaceholder>
    </section>
  );
}

/** Matches `CommandInput`: `.command-preparation` body (description, textarea, fields, run policy) + footer. */
function InputSectionPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label} className="panel-content min-h-0 flex-1">
      <div className="min-h-0 flex-1 overflow-hidden">
        <section className="panel-content-body command-preparation">
          <div className="flex flex-col">
            <TextPlaceholder width="fourFifths" />
            <TextPlaceholder width="half" />
          </div>
          <div className="settings-field">
            <TextPlaceholder width="third" />
            <Skeleton className="min-h-24 w-full rounded-2xl" />
          </div>
          <FieldsPlaceholder count={2} />
          <div className="run-policy">
            <div className="flex items-center gap-2">
              <Skeleton className="size-3.5 shrink-0 rounded-full" />
              <TextPlaceholder size="xs" width="half" className="flex-1" />
            </div>
            <div className="flex items-center gap-2">
              <Skeleton className="size-3.5 shrink-0 rounded-full" />
              <TextPlaceholder size="xs" width="twoFifths" className="flex-1" />
            </div>
          </div>
        </section>
      </div>
      <div className="command-run-footer">
        <div className="command-run-actions">
          <Skeleton className="h-8 w-32 rounded-2xl" />
          <Skeleton className="h-8 w-24 rounded-2xl" />
        </div>
      </div>
    </LoadingPlaceholder>
  );
}

/** Suspense boundary with the content-shaped skeleton matching a secondary panel view. */
export function PanelSectionSuspense({
  kind,
  label,
  children,
}: {
  kind: 'history' | 'apps' | 'input';
  label: string;
  children: ReactNode;
}) {
  const fallback =
    kind === 'history' ? (
      <HistorySectionPlaceholder label={label} />
    ) : kind === 'apps' ? (
      <AppsSectionPlaceholder label={label} />
    ) : (
      <InputSectionPlaceholder label={label} />
    );
  return <Suspense fallback={fallback}>{children}</Suspense>;
}
