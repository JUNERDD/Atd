import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import { ItemGroup } from '@atd/ui/components/item';
import type { SettingsSnapshot } from '../../client/settings-contract';
import {
  InterfaceLayoutPage,
  InterfaceLayoutRow,
} from '../plugins/layout-settings/interface-layout-page';
import { AppearanceRow } from './appearance-row';
import { ColorThemePage } from './color-theme-page';
import { ColorThemeRow } from './color-theme-row';
import { GlowEffectsRow } from './glow-effects-row';
import { MiniPanelOpenRow } from './mini-panel-open-row';
import { NotificationSettings } from './notification-settings';
import { PanelBackgroundPage } from './panel-background-page';
import { PanelBackgroundSummaryRow } from './panel-background-summary-row';
import { PanelPlacementRow } from './panel-placement-row';
import { RecordingSettings } from './recording-settings';
import { ResultMarkdownRow } from './result-markdown-row';
import { ScreenshotSettings } from './screenshot-settings';
import { SelectionToolbarSettings } from './selection-toolbar-settings';
import { SettingsHeading } from './settings-heading';
import type { SettingsPageTarget, SettingsSearchPage } from './settings-navigation';
import { SettingsSwitchRow } from './settings-switch-row';
import { ShortcutConflictHint } from './shortcut-conflict-hint';
import { ShortcutRow } from './shortcut-row';
import { TelemetrySettings } from './telemetry-settings';
import { usePanelBackground } from './use-panel-background';
import { useSettingsPageHistory } from './use-settings-page-history';
import { useShortcutSettings } from './use-shortcut-settings';
import { DevelopmentSyncSettings } from './development-sync-settings';

/**
 * General's pages: the overview, and the color theme's, interface layout's and panel background's
 * that rows open.
 */
const OVERVIEW = { page: 'overview' } as const;
const COLOR_THEME = { page: 'colorTheme' } as const;
const INTERFACE_LAYOUT = { page: 'interfaceLayout' } as const;
const PANEL_BACKGROUND = { page: 'panelBackground' } as const;
type GeneralRoute =
  | typeof OVERVIEW
  | typeof COLOR_THEME
  | typeof INTERFACE_LAYOUT
  | typeof PANEL_BACKGROUND;
const SEARCH_PAGES: Partial<Record<SettingsSearchPage, GeneralRoute>> = {
  panelBackground: PANEL_BACKGROUND,
};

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
  const { t } = useTranslation('settings');
  const settings = useShortcutSettings(snapshot);
  const history = useSettingsPageHistory<GeneralRoute>(OVERVIEW);
  // Here rather than on its page, so a save still running when the page closes ends in order.
  const panelBackground = usePanelBackground(snapshot);
  // Only the desktop app registers global shortcuts and owns window preferences.
  const desktopApp = window.desktop !== undefined;
  const recording = settings.recording !== null;
  const panelFailed = desktopApp && snapshot?.shortcutAvailable === false;
  const screenshotFailed = desktopApp && snapshot?.screenshotShortcutAvailable === false;
  // Without keys the shortcut registers nothing, so its row says why it has none instead.
  const recordUnbound = settings.unboundText('recordScreen');
  const recordFailed = desktopApp && !recordUnbound && snapshot?.recordShortcutAvailable === false;
  const restoring = settings.shortcutBusy === 'all';
  const restoreUnavailable = settings.shortcutBusy !== null || settings.allDefault;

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

  return (
    <>
      <SettingsHeading title={t('general.title')} description={t('general.description')} />
      <div className="settings-shortcut-groups">
        {import.meta.env.DEV && <DevelopmentSyncSettings />}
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
        {/* Task notifications are the shell's, so the group needs its bridge. */}
        {window.desktop?.notifications && <NotificationSettings />}
        {/* The toolbar over other apps' selected text is the desktop app's, like its window. */}
        {desktopApp && <SelectionToolbarSettings snapshot={snapshot} />}
        {/* Screenshot preferences push to the native macOS shell, so they require the desktop app. */}
        {desktopApp && <ScreenshotSettings snapshot={snapshot} />}
        {desktopApp && <RecordingSettings />}
        <section className="settings-shortcut-group" aria-labelledby="settings-global-shortcuts">
          <h3 id="settings-global-shortcuts" className="settings-section-title">
            {t('shortcuts.groups.global')}
          </h3>
          <Card size="sm" className="settings-card">
            <ItemGroup>
              <ShortcutRow
                action="togglePanel"
                label={t('shortcuts.actions.togglePanel.label')}
                description={t('shortcuts.actions.togglePanel.description')}
                settings={settings}
                error={panelFailed ? t('shortcuts.errors.register') : undefined}
              />
              <ShortcutRow
                action="captureScreenshot"
                label={t('shortcuts.actions.captureScreenshot.label')}
                description={t('shortcuts.actions.captureScreenshot.description')}
                settings={settings}
                error={screenshotFailed ? t('shortcuts.errors.register') : undefined}
              />
              <ShortcutRow
                action="recordScreen"
                label={t('shortcuts.actions.recordScreen.label')}
                description={t('shortcuts.actions.recordScreen.description')}
                settings={settings}
                error={recordUnbound || (recordFailed ? t('shortcuts.errors.register') : undefined)}
              />
            </ItemGroup>
          </Card>
          {/* Only global shortcuts can collide with another app's; an error says it itself. */}
          {!panelFailed && !screenshotFailed && !recordFailed && <ShortcutConflictHint />}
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
              <p
                id="settings-shortcut-restore-error"
                className="settings-inline-error"
                role="alert"
              >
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
        <TelemetrySettings snapshot={snapshot} />
      </div>
    </>
  );
}
