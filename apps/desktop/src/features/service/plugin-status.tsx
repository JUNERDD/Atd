import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginSummary } from '@atd/agent-contracts';
import { Alert, AlertDescription, AlertTitle } from '@atd/ui/components/alert';

/**
 * Why a plugin cannot be turned on: its engine range rejects this app. Nothing shows otherwise. An
 * installed plugin that asks for more than the user approved says so with its permissions
 * (`PluginConsentAlerts`).
 */
export function PluginStatusAlerts({
  name,
  engine,
}: {
  name: string;
  engine?: PluginSummary['engine'];
}) {
  const { t } = useTranslation('settings');
  return (
    <>
      {engine && !engine.compatible ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('extensions.plugins.page.incompatibleTitle', { name })}</AlertTitle>
          <AlertDescription>
            {t('extensions.plugins.page.incompatible', { required: engine.required })}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}
