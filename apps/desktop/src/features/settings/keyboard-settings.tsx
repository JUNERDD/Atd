import { RESERVED_SHORTCUT_IDS } from '@atd/agent-contracts';
import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import { ItemGroup } from '@atd/ui/components/item';
import { ShortcutConflictHint } from './shortcut-conflict-hint';
import { GlobalShortcutRow } from './global-shortcut-row';
import { ShortcutRow } from './shortcut-row';
import type { useShortcutSettings } from './use-shortcut-settings';

const IN_APP_SHORTCUTS = [
  {
    action: 'cycleModelAlias',
    labelKey: 'shortcuts.actions.cycleModelAlias.label',
    descriptionKey: 'shortcuts.actions.cycleModelAlias.description',
  },
  {
    action: 'newConversation',
    labelKey: 'shortcuts.actions.newConversation.label',
    descriptionKey: 'shortcuts.actions.newConversation.description',
  },
  {
    action: 'openSettings',
    labelKey: 'shortcuts.actions.openSettings.label',
    descriptionKey: 'shortcuts.actions.openSettings.description',
  },
  {
    action: 'sendMessage',
    labelKey: 'shortcuts.actions.sendMessage.label',
    descriptionKey: 'shortcuts.actions.sendMessage.description',
  },
  {
    action: 'newLine',
    labelKey: 'shortcuts.actions.newLine.label',
    descriptionKey: 'shortcuts.actions.newLine.description',
  },
] as const;

export function KeyboardSettings({
  settings,
}: {
  settings: ReturnType<typeof useShortcutSettings>;
}) {
  const { t } = useTranslation('settings');
  const restoring = settings.shortcutBusy === 'all';
  const restoreUnavailable = settings.shortcutBusy !== null || settings.allDefault;

  return (
    <>
      <section className="settings-shortcut-group" aria-labelledby="settings-global-shortcuts">
        <h3 id="settings-global-shortcuts" className="settings-section-title">
          {t('shortcuts.groups.global')}
        </h3>
        <Card size="sm" className="settings-card">
          <ItemGroup>
            {RESERVED_SHORTCUT_IDS.map((action) => (
              <GlobalShortcutRow key={action} action={action} settings={settings} overview />
            ))}
          </ItemGroup>
        </Card>
        {/* Only global shortcuts can collide with another app's; an error says it itself. */}
        {!RESERVED_SHORTCUT_IDS.some(settings.registrationFailed) && <ShortcutConflictHint />}
      </section>
      <section className="settings-shortcut-group" aria-labelledby="settings-in-app-shortcuts">
        <h3 id="settings-in-app-shortcuts" className="settings-section-title">
          {t('shortcuts.groups.inApp')}
        </h3>
        <Card size="sm" className="settings-card">
          <ItemGroup>
            {IN_APP_SHORTCUTS.map(({ action, labelKey, descriptionKey }) => (
              <ShortcutRow
                key={action}
                action={action}
                label={t(labelKey)}
                description={t(descriptionKey)}
                settings={settings}
                error={
                  action === 'cycleModelAlias'
                    ? settings.unboundText('cycleModelAlias') || undefined
                    : undefined
                }
              />
            ))}
          </ItemGroup>
        </Card>
        {/* Restores both global and in-app shortcuts, so it sits directly below the shortcut groups. */}
        <div className="settings-shortcut-restore">
          {settings.errors.restore && (
            <p id="settings-shortcut-restore-error" className="settings-inline-error" role="alert">
              <CircleAlert aria-hidden="true" />
              <span>{settings.errors.restore}</span>
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="aria-disabled:opacity-50"
            data-settings-anchor="shortcuts-restore-defaults"
            disabled={settings.unavailable}
            // Stays focusable once everything is default again, so focus does not drop away.
            aria-disabled={restoreUnavailable || undefined}
            aria-busy={restoring || undefined}
            aria-describedby={
              settings.errors.restore ? 'settings-shortcut-restore-error' : undefined
            }
            onClick={settings.restoreDefaults}
          >
            {restoring ? t('shortcuts.restoring') : t('shortcuts.restoreDefaults')}
          </Button>
        </div>
      </section>
    </>
  );
}
