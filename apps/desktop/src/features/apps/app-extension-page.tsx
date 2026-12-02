import { useTranslation } from 'react-i18next';
import type { AppSummary } from '@atd/agent-contracts';
import { SettingsEditorPlaceholder } from '../settings/settings-page-placeholder';
import { ExtensionLoadError } from '../service/extension-detail-fields';
import { AppConfirmDialog } from './app-dialogs';
import { AppDetailPage } from './app-detail-page';
import { useAppActions } from './use-app-actions';
import { useAppConfirmations } from './use-app-confirmations';
import './apps.css';

/**
 * One app's page as a sub-page of Extensions (C38 §10), which the app's card and its More › View
 * details open from either filter, and the links to an app open with the Apps filter behind it.
 * The app is read from the list (`apps`, null until it answers), so a link that arrives first
 * shows the page loading, or why the list could not be read; the section leaves a page whose app is
 * gone. A migrated app's permissions link to its plugin page (`onOpenPlugin`).
 */
export function ExtensionAppPage({
  appId,
  apps,
  error,
  onRetry,
  onOpenPlugin,
}: {
  appId: string;
  apps: readonly AppSummary[] | null;
  error: string | null;
  onRetry: () => void;
  onOpenPlugin: () => void;
}) {
  const { t } = useTranslation('apps');
  const actions = useAppActions();
  const confirmations = useAppConfirmations(actions);
  const app = apps?.find(({ id }) => id === appId);
  return (
    <section className="app-settings">
      {app ? (
        <AppDetailPage
          key={app.id}
          app={app}
          actions={actions}
          confirmations={confirmations}
          onOpenPlugin={app.migrated ? onOpenPlugin : undefined}
        />
      ) : error !== null ? (
        <ExtensionLoadError message={error} onRetry={onRetry} />
      ) : (
        <SettingsEditorPlaceholder label={t('panel.loading')} />
      )}
      <AppConfirmDialog confirmation={confirmations.confirmation} onClose={confirmations.close} />
    </section>
  );
}
