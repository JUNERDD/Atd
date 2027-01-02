import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@atd/ui/components/card';
import { ItemGroup } from '@atd/ui/components/item';
import type { SettingsSnapshot } from '../../client/settings-contract';
import {
  InterfaceLayoutPage,
  InterfaceLayoutRow,
} from '../plugins/layout-settings/interface-layout-page';
import { useClipboardState } from '../clipboard/use-clipboard-state';
import { ClipboardSettings } from './clipboard-settings';
import { AppearanceRow } from './appearance-row';
import { ColorThemePage } from './color-theme-page';
import { ColorThemeRow } from './color-theme-row';
import { GlowEffectsRow } from './glow-effects-row';
import { MiniPanelOpenRow } from './mini-panel-open-row';
import { GeneralFeatures } from './general-features';
import { GlobalShortcutRow } from './global-shortcut-row';
import { KeyboardSettings } from './keyboard-settings';
import { useNotificationSettings } from './use-notification-settings';
import { NotificationSettings } from './notification-settings';
import { PanelBackgroundPage } from './panel-background-page';
import { PanelBackgroundSummaryRow } from './panel-background-summary-row';
import { PanelPlacementRow } from './panel-placement-row';
import { RecordingSettings } from './recording-settings';
import { ResultMarkdownRow } from './result-markdown-row';
import { ScreenshotSettings } from './screenshot-settings';
import { SelectionToolbarSettings } from './selection-toolbar-settings';
import { SettingsHeading } from './settings-heading';
import {
  GENERAL_FEATURES,
  type SettingsPageTarget,
  type SettingsSearchPage,
} from './settings-navigation';
import { SettingsSwitchRow } from './settings-switch-row';
import { usePanelBackground } from './use-panel-background';
import { useSettingsPageHistory } from './use-settings-page-history';
import { useShortcutSettings } from './use-shortcut-settings';
import { DevelopmentSyncSettings } from './development-sync-settings';

const OVERVIEW = { page: 'overview' } as const;
const COLOR_THEME = { page: 'colorTheme' } as const;
const INTERFACE_LAYOUT = { page: 'interfaceLayout' } as const;
const PANEL_BACKGROUND = { page: 'panelBackground' } as const;
type GeneralRoute =
  | typeof OVERVIEW
  | typeof COLOR_THEME
  | typeof INTERFACE_LAYOUT
  | typeof PANEL_BACKGROUND
  | (typeof GENERAL_FEATURES)[keyof typeof GENERAL_FEATURES];
const SEARCH_PAGES: Partial<Record<SettingsSearchPage, GeneralRoute>> = {
  panelBackground: PANEL_BACKGROUND,
  ...GENERAL_FEATURES,
};

export function GeneralSettings({
  snapshot,
  activePage,
  onRecordingChange,
}: {
  snapshot: SettingsSnapshot | null;
  /** The latest search request for a page; each new nonce for General enters it there. */
  activePage?: SettingsPageTarget | null;
  onRecordingChange: (recording: boolean) => void;
}) {
  const { t } = useTranslation(['settings', 'clipboard']);
  const clipboardBridge = window.desktop?.clipboardSettings;
  const clipboard = useClipboardState(clipboardBridge);
  const prefs = clipboard.state;
  const clipboardStatus =
    clipboard.failed || prefs?.storageError
      ? t('clipboard:statusUnavailable')
      : !prefs
        ? undefined
        : prefs.denied
          ? t('clipboard:needsPermission')
          : prefs.enabled
            ? prefs.days === 0
              ? t('clipboard:recordingNoExpiry')
              : t('clipboard:recording', { count: prefs.days })
            : prefs.itemCount > 0
              ? t('clipboard:paused')
              : t('clipboard:disabled');
  const settings = useShortcutSettings(snapshot);
  const notifications = useNotificationSettings();
  const history = useSettingsPageHistory<GeneralRoute>(OVERVIEW);
  // Here rather than on its page, so a save still running when the page closes ends in order.
  const panelBackground = usePanelBackground(snapshot);
  // Only the desktop app registers global shortcuts and owns window preferences.
  const desktopApp = window.desktop !== undefined;
  const recording = settings.recording !== null;
  useEffect(() => {
    onRecordingChange(recording);
    return () => onRecordingChange(false);
  }, [onRecordingChange, recording]);

  // A search result enters General at its page, or at the overview, once per request.
  const [linked, setLinked] = useState<number | null>(null);
  if (activePage?.section === 'general' && activePage.nonce !== linked) {
    setLinked(activePage.nonce);
    const target = activePage.page ? SEARCH_PAGES[activePage.page] : undefined;
    if (target) history.reset(target);
    else history.reset();
  }
  if (history.route === PANEL_BACKGROUND) return <PanelBackgroundPage settings={panelBackground} />;
  if (history.route === COLOR_THEME) return <ColorThemePage snapshot={snapshot} />;
  if (history.route === INTERFACE_LAYOUT) return <InterfaceLayoutPage snapshot={snapshot} />;

  const route = history.route;
  if ('label' in route) {
    return (
      <>
        {route.page !== 'clipboard' && (
          <SettingsHeading
            subpage
            title={t(route.label)}
            backLabel={t('general.back')}
            description={route.page === 'keyboard' ? t('general.keyboardHint') : undefined}
          />
        )}
        <div className="settings-shortcut-groups">
          {route.page === 'selectionToolbar' && <SelectionToolbarSettings snapshot={snapshot} />}
          {route.page === 'clipboard' && clipboardBridge && (
            <ClipboardSettings
              shortcuts={settings}
              bridge={clipboardBridge}
              {...clipboard}
              accessibility={snapshot?.accessibilityTrusted}
            />
          )}
          {route.page === 'notifications' && <NotificationSettings settings={notifications} />}
          {route.page === 'capture' && (
            <>
              <ScreenshotSettings snapshot={snapshot} shortcuts={settings} />
              <RecordingSettings shortcuts={settings} />
            </>
          )}
          {route.page === 'keyboard' && <KeyboardSettings settings={settings} />}
        </div>
      </>
    );
  }

  return (
    <>
      <SettingsHeading title={t('general.title')} />
      <div className="settings-shortcut-groups">
        <GeneralFeatures
          snapshot={snapshot}
          notifications={notifications}
          clipboardStatus={clipboardStatus}
          settings={settings}
          onOpen={(page) => history.open(GENERAL_FEATURES[page])}
        />
        {/* The color scheme and theme, interface layout, panel background, glows and result
            Markdown are the desktop app's: the shell mirrors them onto its windows. */}
        {desktopApp && (
          <section className="settings-shortcut-group" aria-labelledby="settings-appearance-group">
            <h3 id="settings-appearance-group" className="settings-section-title">
              {t('shortcuts.groups.appearance')}
            </h3>
            <Card size="sm" className="settings-card">
              <ItemGroup>
                <AppearanceRow snapshot={snapshot} />
                <ColorThemeRow snapshot={snapshot} onOpen={() => history.open(COLOR_THEME)} />
                <InterfaceLayoutRow
                  snapshot={snapshot}
                  onOpen={() => history.open(INTERFACE_LAYOUT)}
                />
                <PanelBackgroundSummaryRow
                  settings={panelBackground}
                  onOpen={() => history.open(PANEL_BACKGROUND)}
                />
                <GlowEffectsRow snapshot={snapshot} />
                <ResultMarkdownRow snapshot={snapshot} />
              </ItemGroup>
            </Card>
          </section>
        )}
        {/* Window and startup preferences belong to the desktop app; a browser tab has none. */}
        {desktopApp && (
          <section className="settings-shortcut-group" aria-labelledby="settings-window-group">
            <h3 id="settings-window-group" className="settings-section-title">
              {t('shortcuts.groups.window')}
            </h3>
            <Card size="sm" className="settings-card">
              <ItemGroup>
                <GlobalShortcutRow action="togglePanel" settings={settings} />
                {/* Null where the OS login item is unavailable: development builds and Linux. */}
                {settings.openAtLogin !== null && (
                  <SettingsSwitchRow
                    id="settings-open-at-login"
                    anchor="settings-open-at-login"
                    title={t('shortcuts.openAtLogin')}
                    description={t('shortcuts.preferenceNotes.openAtLogin')}
                    checked={settings.openAtLogin}
                    disabled={settings.unavailable}
                    pending={settings.preferencePending.login}
                    note={
                      settings.errors.login ??
                      (settings.loginApprovalNeeded
                        ? t('shortcuts.status.openAtLoginApproval')
                        : undefined)
                    }
                    onCheckedChange={(value) => void settings.changeOpenAtLogin(value)}
                  />
                )}
                {/* macOS keeps the menu bar status item either way, so the panel stays reachable. */}
                {settings.platform === 'darwin' && (
                  <SettingsSwitchRow
                    id="settings-show-in-dock"
                    anchor="settings-show-in-dock"
                    title={t('shortcuts.showInDock')}
                    description={t('shortcuts.preferenceNotes.showInDock')}
                    checked={settings.showInDock}
                    disabled={settings.unavailable}
                    pending={settings.preferencePending.dock}
                    note={settings.errors.dock}
                    onCheckedChange={(value) => void settings.changeShowInDock(value)}
                  />
                )}
                <SettingsSwitchRow
                  id="settings-always-on-top"
                  anchor="settings-always-on-top"
                  title={t('shortcuts.alwaysOnTop')}
                  description={t('shortcuts.preferenceNotes.alwaysOnTop')}
                  checked={settings.pinned}
                  disabled={settings.unavailable}
                  pending={settings.preferencePending.pin}
                  note={settings.errors.pin}
                  onCheckedChange={(value) => void settings.changePinned(value)}
                />
                <PanelPlacementRow snapshot={snapshot} />
                {/* The mini panel on the screen edge: its switch waits for the shell's first report. */}
                <SettingsSwitchRow
                  id="settings-mini-panel"
                  anchor="settings-mini-panel"
                  title={t('shortcuts.miniPanel')}
                  description={t('shortcuts.preferenceNotes.miniPanel')}
                  checked={settings.miniPanelShown ?? false}
                  disabled={settings.unavailable || settings.miniPanelShown === null}
                  pending={settings.preferencePending.miniPanel}
                  note={settings.errors.miniPanel}
                  onCheckedChange={(value) => void settings.changeMiniPanel(value)}
                />
                <MiniPanelOpenRow settings={settings} />
              </ItemGroup>
            </Card>
          </section>
        )}
        {import.meta.env.DEV && <DevelopmentSyncSettings />}
      </div>
    </>
  );
}
