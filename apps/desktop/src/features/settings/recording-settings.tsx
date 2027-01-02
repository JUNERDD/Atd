import { useTranslation } from 'react-i18next';
import { Card } from '@atd/ui/components/card';
import { ItemGroup } from '@atd/ui/components/item';
import { GlobalShortcutRow } from './global-shortcut-row';
import type { useShortcutSettings } from './use-shortcut-settings';
import { SaveLocationRow } from './save-location-row';

/** General › Screen recording: the global shortcut and local save location. */
export function RecordingSettings({
  shortcuts,
}: {
  shortcuts: ReturnType<typeof useShortcutSettings>;
}) {
  const { t } = useTranslation('settings');
  if (!window.desktop) return null;

  return (
    <section className="settings-shortcut-group" aria-labelledby="settings-recording-group">
      <h3 id="settings-recording-group" className="settings-section-title">
        {t('recording.title')}
      </h3>
      <Card size="sm" className="settings-card">
        <ItemGroup>
          <GlobalShortcutRow action="recordScreen" settings={shortcuts} />
          {window.desktop.saveLocation && (
            <SaveLocationRow
              kind="recording"
              anchor="settings-recording-save-location"
              label={t('saveLocation.label')}
              description={t('recording.saveLocation.description')}
              saveFailedMessage={t('recording.saveLocation.saveFailed')}
            />
          )}
        </ItemGroup>
      </Card>
    </section>
  );
}
