import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppSummary } from '@atd/agent-contracts';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { useSettingsSubpage } from '../settings/settings-navigation';
import { AppDataSection } from './app-data';
import { AppDetailHero } from './app-detail-hero';
import { RenameAppDialog } from './app-dialogs';
import { AppPermissionsSection } from './app-grants';
import { AppWidgetsSection } from './app-widgets';
import type { AppActions } from './use-app-actions';
import type { useAppConfirmations } from './use-app-confirmations';
import { useAppIntent } from './use-app-intent';
import { appsBridge, useAppDetail } from './use-apps';
import './apps.css';

/**
 * One app's page in Settings, a sub-page of Extensions ("Extensions › name" in the header's
 * breadcrumb, `ExtensionAppPage`): the app's identity and actions, followed by widgets,
 * permissions and data. App invalidation refreshes the page and any open version history.
 */
export function AppDetailPage({
  app,
  actions,
  confirmations,
  onOpenPlugin,
}: {
  /** The app as the list has it, shown while its details load. */
  app: AppSummary;
  actions: AppActions;
  confirmations: ReturnType<typeof useAppConfirmations>;
  /** Opens the plugin page of an app that became a plugin. */
  onOpenPlugin?: (() => void) | undefined;
}) {
  const { t } = useTranslation('apps');
  const { detail, error, retry } = useAppDetail(app.id);
  const busy = actions.busy.has(app.id);
  const { pending, start } = useAppIntent(busy);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const name = detail?.name ?? app.name;
  const named = { id: app.id, name };
  useSettingsSubpage({ title: name, backLabel: t('detail.back') });

  return (
    <section className="app-detail" aria-label={t('detail.label')}>
      <ScrollArea className="settings-page-scroll" gutter="none" scrollShadow>
        <div className="app-detail-body">
          <AppDetailHero
            app={app}
            detail={detail}
            busy={busy}
            pending={pending}
            onOpen={() => start('open', () => void actions.open(app.id))}
            onEdit={() =>
              start('edit', () => {
                void actions.edit(app.id).then((taskId) => {
                  if (taskId) void appsBridge().showTask(taskId);
                });
              })
            }
            onRevert={(version) =>
              start(`revert:${version}`, () => void actions.revert(app.id, version))
            }
            onRename={() => setRenaming(named)}
            onDelete={() => start('delete', () => confirmations.confirmDelete(named))}
          />
          {detail && detail.widgets.length > 0 && (
            <AppWidgetsSection
              appId={app.id}
              appName={name}
              revision={detail.revision}
              widgets={detail.widgets}
            />
          )}
          <AppPermissionsSection
            detail={detail}
            error={error}
            onRetry={retry}
            busy={busy}
            pending={pending}
            onChange={(capability, state) =>
              start(`grant:${capability}`, () => void actions.setGrant(app.id, capability, state))
            }
            pluginPage={onOpenPlugin && { appName: name, onOpen: onOpenPlugin }}
          />
          <AppDataSection
            busy={busy}
            pending={pending}
            onClear={() => start('clear', () => confirmations.confirmClearData(named))}
            onDelete={() => start('delete', () => confirmations.confirmDelete(named))}
          />
        </div>
      </ScrollArea>
      <RenameAppDialog app={renaming} onClose={() => setRenaming(null)} onSave={actions.rename} />
    </section>
  );
}
