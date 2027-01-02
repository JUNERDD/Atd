import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bell,
  ChevronRight,
  ClipboardList,
  Keyboard,
  Scan,
  TextCursorInput,
  type LucideIcon,
} from 'lucide-react';
import { Card } from '@atd/ui/components/card';
import { Item, ItemGroup, ItemTitle } from '@atd/ui/components/item';
import type { SettingsSnapshot } from '../../client/settings-contract';
import { shortcutKeys } from '../../lib/shortcuts';
import { GENERAL_FEATURES, type GeneralFeature } from './settings-navigation';
import type { useNotificationSettings } from './use-notification-settings';
import type { useShortcutSettings } from './use-shortcut-settings';
import '../../components/open-row.css';

function FeatureRow({
  icon: Icon,
  title,
  summary,
  onOpen,
}: {
  icon: LucideIcon;
  title: string;
  summary: string | undefined;
  onOpen: () => void;
}) {
  const id = useId();
  return (
    <Item asChild size="sm" className="settings-card-row settings-feature-row open-row">
      <li>
        <button
          type="button"
          className="open-row-button"
          aria-labelledby={id}
          aria-describedby={summary ? `${id}-value` : undefined}
          onClick={onOpen}
        />
        <Icon aria-hidden="true" />
        <ItemTitle id={id} className="whitespace-normal">
          {title}
        </ItemTitle>
        {summary && (
          <span id={`${id}-value`} className="settings-feature-value">
            {summary}
          </span>
        )}
        <ChevronRight className="settings-panel-chevron" aria-hidden="true" />
      </li>
    </Item>
  );
}

/** The preference groups share the same live values with their detail pages. */
export function GeneralFeatures({
  snapshot,
  settings,
  notifications,
  clipboardStatus,
  onOpen,
}: {
  snapshot: SettingsSnapshot | null;
  settings: ReturnType<typeof useShortcutSettings>;
  notifications: ReturnType<typeof useNotificationSettings>;
  clipboardStatus: string | undefined;
  onOpen: (page: GeneralFeature) => void;
}) {
  const { t } = useTranslation(['settings', 'clipboard']);
  const toolbar = snapshot?.selectionToolbar;
  const binding = settings.bindings.togglePanel;
  const denied = notifications.permission === 'denied';
  return (
    <section className="settings-shortcut-group" aria-labelledby="settings-features">
      <h3 className="settings-section-title" id="settings-features">
        {t('general.features')}
      </h3>
      <Card size="sm" className="settings-card">
        <ItemGroup>
          {window.desktop && (
            <FeatureRow
              icon={TextCursorInput}
              title={t(GENERAL_FEATURES.selectionToolbar.label)}
              summary={
                toolbar &&
                (toolbar.enabled
                  ? t(`selectionToolbar.activation.modes.${toolbar.activation}`)
                  : t('general.toolbarOff'))
              }
              onOpen={() => onOpen('selectionToolbar')}
            />
          )}
          {window.desktop?.clipboardSettings && (
            <FeatureRow
              icon={ClipboardList}
              title={t(GENERAL_FEATURES.clipboard.label)}
              summary={clipboardStatus}
              onOpen={() => onOpen('clipboard')}
            />
          )}
          {window.desktop?.notifications && (
            <FeatureRow
              icon={Bell}
              title={t(GENERAL_FEATURES.notifications.label)}
              summary={
                notifications.unavailable
                  ? undefined
                  : denied
                    ? t('notifications.denied.title')
                    : t('general.finished', {
                        mode: t(
                          `notifications.finished.modes.${notifications.preferences.finished}`,
                        ),
                      })
              }
              onOpen={() => onOpen('notifications')}
            />
          )}
          {window.desktop && (
            <FeatureRow
              icon={Scan}
              title={t(GENERAL_FEATURES.capture.label)}
              summary={
                snapshot
                  ? t('general.confirm', {
                      action: t(
                        `screenshot.confirmAction.modes.${snapshot.screenshotConfirmAction}`,
                      ),
                    })
                  : undefined
              }
              onOpen={() => onOpen('capture')}
            />
          )}
          <FeatureRow
            icon={Keyboard}
            title={t(GENERAL_FEATURES.keyboard.label)}
            summary={
              settings.unavailable
                ? undefined
                : binding
                  ? t('general.panelShortcut', {
                      keys: shortcutKeys(binding, settings.platform).join(''),
                    })
                  : t('general.noPanelShortcut')
            }
            onOpen={() => onOpen('keyboard')}
          />
        </ItemGroup>
      </Card>
    </section>
  );
}
