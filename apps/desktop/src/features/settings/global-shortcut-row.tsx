import { useTranslation } from 'react-i18next';
import { ShortcutRow } from './shortcut-row';
import type { GlobalShortcutAction } from '@atd/agent-contracts';
import type { useShortcutSettings } from './use-shortcut-settings';

/** Feature pages name the shortcut explicitly. The keyboard overview already groups it. */
export function GlobalShortcutRow({
  action,
  settings,
  overview = false,
}: {
  action: GlobalShortcutAction;
  settings: ReturnType<typeof useShortcutSettings>;
  overview?: boolean;
}) {
  const { t } = useTranslation('settings');
  const error = settings.registrationFailed(action)
    ? t('shortcuts.errors.register')
    : settings.unboundText(action);
  return (
    <ShortcutRow
      action={action}
      label={
        overview
          ? t(`shortcuts.actions.${action}.label`)
          : t(`shortcuts.actions.${action}.shortcut`)
      }
      description={t(`shortcuts.actions.${action}.description`)}
      settings={settings}
      error={error || undefined}
    />
  );
}
