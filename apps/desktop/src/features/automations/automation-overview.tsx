import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert, Plus, Zap } from 'lucide-react';
import type { AutomationItem } from '@atd/agent-contracts';
import { Alert, AlertDescription, AlertTitle } from '@atd/ui/components/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@atd/ui/components/alert-dialog';
import { Button } from '@atd/ui/components/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@atd/ui/components/empty';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { useCompositionQuery } from '@atd/ui/lib/ime';
import { ItemsPlaceholder, LoadingPlaceholder } from '../../components/loading-placeholder';
import { showErrorToast } from '../../components/toast-store';
import { useActionFooter } from '../../components/use-overlay-footer';
import { ExtensionLoadError } from '../service/extension-detail-fields';
import { SettingsFooterSwitch } from '../settings/settings-footer-switch';
import { SettingsHeading } from '../settings/settings-heading';
import { useSettingsSectionExit } from '../settings/settings-navigation';
import { SettingsSearchField } from '../settings/settings-search-field';
import { needsNewTime } from './automation-draft';
import { AutomationList } from './automation-list';
import { triggerNames } from './automation-words';
import { useAutomationSwitches } from './use-automation-switches';
import { automationsBridge, type useAutomations } from './use-automations';

/**
 * The Automations overview: the heading with search and New automation, then the list, or its
 * loading, failed, empty, no-match or unreadable-store state, scrolling under the heading. The
 * global pause is a setting of the whole page, not an automation, so it stays out of the list and
 * floats in the page's footer, as the Memory section's learning switches do.
 */
export function AutomationOverview({
  list,
  onCreate,
  onOpen,
  onRuns,
  onRun,
  onTurnOnInEditor,
  onDuplicate,
}: {
  list: ReturnType<typeof useAutomations>;
  onCreate: () => void;
  onOpen: (item: AutomationItem) => void;
  onRuns: (item: AutomationItem) => void;
  onRun: (item: AutomationItem) => void;
  /**
   * Turning on what the service refuses as saved: a one-time automation whose time has passed,
   * or a plugin's automation nobody set up yet. Its editor opens switched on, for a new time or
   * for the settings its runs need.
   */
  onTurnOnInEditor: (item: AutomationItem) => void;
  onDuplicate: (item: AutomationItem) => void;
}) {
  const { t } = useTranslation('automations');
  const { automations, paused, problem, error, retry } = list;
  const search = useCompositionQuery();
  const searchInput = useRef<HTMLInputElement>(null);
  useSettingsSectionExit(() => search.change(''));
  const [deleting, setDeleting] = useState<AutomationItem | null>(null);
  const { toggle, pending, pause } = useAutomationSwitches(t);
  const footerRef = useActionFooter<HTMLElement>();
  const create = (
    <Button disabled={!automations} onClick={onCreate}>
      <Plus />
      {t('list.new')}
    </Button>
  );
  return (
    <section className="automation-settings automation-overview">
      <SettingsHeading title={t('list.title')} description={t('list.description')}>
        <SettingsSearchField
          search={search}
          ref={searchInput}
          aria-label={t('list.searchLabel')}
          placeholder={t('list.searchPlaceholder')}
          disabled={!automations?.length}
        />
        {create}
      </SettingsHeading>
      {/* The list scrolls under the heading and search; the footer floats over its end. */}
      <ScrollArea
        className="settings-page-scroll"
        viewportClassName="overlay-footer-fade [&>div]:flex! [&>div]:flex-col [&>div]:min-h-full"
        gutter="none"
        scrollShadow
      >
        <div className="automation-overview-body">
          {problem !== null && (
            <Alert variant="destructive" className="automation-store-problem">
              <CircleAlert />
              <AlertTitle>{t('list.storeProblemTitle')}</AlertTitle>
              <AlertDescription>
                <p>{t('list.storeProblem')}</p>
                <p className="automation-problem-detail font-mono">{problem}</p>
              </AlertDescription>
            </Alert>
          )}
          {automations === null ? (
            error ? (
              <ExtensionLoadError message={error} onRetry={retry} />
            ) : (
              // Rows at the list's `Item` size; the trailing switch stands in for the controls.
              <LoadingPlaceholder label={t('list.loading')}>
                <ItemsPlaceholder size="sm" variant="outline" />
              </LoadingPlaceholder>
            )
          ) : automations.length ? (
            <AutomationList
              automations={automations}
              query={search.query}
              pendingIds={pending}
              paused={paused}
              unavailable={problem !== null}
              names={triggerNames(automations)}
              onClearSearch={() => {
                search.change('');
                searchInput.current?.focus();
              }}
              onOpen={onOpen}
              onToggle={(item, enabled) =>
                enabled &&
                (needsNewTime(item.automation) || item.status.problem === 'needsConfiguration')
                  ? onTurnOnInEditor(item)
                  : toggle(item.automation.id, enabled)
              }
              onRun={onRun}
              onRuns={onRuns}
              onDuplicate={onDuplicate}
              onDelete={setDeleting}
            />
          ) : (
            <div className="settings-extension-empty">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Zap />
                  </EmptyMedia>
                  <EmptyTitle>{t('list.emptyTitle')}</EmptyTitle>
                  <EmptyDescription>{t('list.emptyDescription')}</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>{create}</EmptyContent>
              </Empty>
            </div>
          )}
        </div>
      </ScrollArea>
      {automations !== null && (automations.length > 0 || paused) && (
        <footer ref={footerRef} className="editor-footer overlay-footer">
          {/* The trailing actions slot, where the other footers keep theirs. */}
          <div>
            <SettingsFooterSwitch
              label={t('list.pause')}
              description={t('list.pauseDescription')}
              checked={paused}
              pending={pause.isPending}
              disabled={problem !== null}
              onCheckedChange={(next) => pause.mutate(next)}
            />
          </div>
        </footer>
      )}
      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('list.deleteTitle', { name: deleting?.automation.name ?? '' })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('list.deleteDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('list.cancel')}</AlertDialogCancel>
            {/* The row leaving the list confirms the deletion; only a failure needs a message. */}
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (deleting)
                  void automationsBridge()
                    .remove(deleting.automation.id)
                    .catch((reason: unknown) => showErrorToast(reason));
              }}
            >
              {t('list.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
