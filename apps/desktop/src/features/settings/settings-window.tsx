import {
  Activity,
  Suspense,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { TooltipProvider } from '@atd/ui/components/tooltip';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { ToastHost } from '../../components/toast';
import { useAppLanguage } from '../../i18n/use-app-language';
import { useAppTheme } from '../../theme/plugin-theme/apply';
import '../agent/agent.css';
import { PluginConsentHost } from '../service/plugin-consent-host';
import { GeneralSettings } from './general-settings';
import { LanguageSelector } from './language-selector';
import {
  AboutSettings,
  AgentSettings,
  AutomationSettings,
  CommandSettings,
  ComputerSettings,
  DiagnosticsSettings,
  MemorySettings,
  PermissionsSettings,
  preloadSettingsSection,
  PrivacySettings,
  ProviderSettingsForm,
  ServiceSettings,
} from './settings-section-loaders';
import { useSettingsSnapshot } from './use-settings';
import {
  SettingsAutomationLinkContext,
  SettingsCommandLinkContext,
  SettingsExtensionLinkContext,
  SettingsMemoryLinkContext,
  SettingsNavigationContext,
  SettingsPageHistoryContext,
  SettingsSectionActiveContext,
  SettingsSubpageContext,
  useSettingsRegistry,
  type SettingsPageControls,
  type SettingsSubpage,
} from './settings-navigation';
import { SettingsContentHeader } from './settings-content-header';
import { SettingsDrawer } from './settings-drawer';
import { SettingsNavPanel } from './settings-nav-panel';
import { SettingsPagePlaceholder } from './settings-page-placeholder';
import { resolveSettingsPlaceholderHint } from './settings-placeholder-hint';
import { findSettingsSection, settingsSections, type SettingsSectionId } from './settings-sections';
import {
  SettingsUnsavedChangesContext,
  useSettingsUnsavedChangesGuard,
} from './settings-unsaved-changes';
import { SettingsUnsavedChangesDialog } from './settings-unsaved-changes-dialog';
import { useSettingsKeys } from './use-settings-keys';
import { initialSettingsSection, useSettingsSection } from './use-settings-section';
import './settings.css';
import './settings-form.css';

preloadSettingsSection(initialSettingsSection());

function subscribeLayout(listener: () => void) {
  const query = window.matchMedia('(min-width: 760px)');
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}
/** A persistent sidebar from 760px; smaller windows open the same navigation in a drawer. */
const getLayout = () => (window.matchMedia('(min-width: 760px)').matches ? 'sidebar' : 'drawer');

export function SettingsWindow() {
  const { t } = useTranslation('settings');
  const { snapshot, loading, failed, retrying, retry } = useSettingsSnapshot();
  const [subpage, registerSubpage] = useSettingsRegistry<SettingsSubpage>();
  const [pages, registerPages, latestPages] = useSettingsRegistry<SettingsPageControls>();
  const unsaved = useSettingsUnsavedChangesGuard(latestPages);
  const [recording, setRecording] = useState(false);
  const nav = useSettingsSection(recording, unsaved.guard.confirmLeave);
  const { section, visited, drawer, setDrawer } = nav;
  preloadSettingsSection(section);
  const layout = useSyncExternalStore(subscribeLayout, getLayout);
  const [previousLayout, setPreviousLayout] = useState(layout);
  // Crossing 760px unmounts the sheet and clears its open state before a later return to narrow.
  if (layout !== previousLayout) {
    setPreviousLayout(layout);
    setDrawer(null);
  }
  const bridge = window.desktop?.settings;
  const currentSection = findSettingsSection(section) ?? settingsSections[0];
  useAppLanguage(snapshot?.language);
  useAppTheme(snapshot);

  // Privacy details open at the top even when the selected sample was far down the list.
  const privacyDepth = section === 'privacy' ? pages?.depth : undefined;
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0;
  }, [section, privacyDepth]);

  useSettingsKeys(recording, {
    search: () => {
      if (layout === 'drawer') setDrawer('search');
      // An already-open drawer needs focus moved too; opening one uses its initialFocus handler.
      const input = document.querySelector<HTMLInputElement>(
        layout === 'drawer'
          ? '.settings-drawer .settings-search input'
          : '.settings-sidebar .settings-search input',
      );
      input?.focus();
      input?.select();
    },
    back: () => {
      if (pages?.canGoBack) pages.back();
    },
    forward: () => {
      if (pages?.canGoForward) pages.forward();
    },
  });

  /**
   * Mounts a section on its first visit and keeps it in the background while another is shown, so
   * its data and state survive switching. A hidden section runs no effects: its subscriptions,
   * header registrations and unsaved-changes reports end, and come back (with fresh data) when it
   * is shown again.
   */
  function page(id: SettingsSectionId, content: ReactNode) {
    if (!visited.includes(id)) return null;
    const shown = section === id;
    const hint = resolveSettingsPlaceholderHint(id, nav);
    return (
      <Activity mode={shown ? 'visible' : 'hidden'}>
        <SettingsSectionActiveContext value={shown}>
          {/* `hidden` lets the layout rules find the shown page (settings.css). */}
          <div className="settings-page" data-section={id} hidden={!shown}>
            <Suspense
              fallback={
                <SettingsPagePlaceholder
                  section={id}
                  hint={hint}
                  label={t('window.loading')}
                  framed={false}
                />
              }
            >
              {content}
            </Suspense>
          </div>
        </SettingsSectionActiveContext>
      </Activity>
    );
  }
  const navPanel = (
    <SettingsNavPanel
      current={section}
      disabled={recording}
      onNavigate={nav.navigate}
      onOpenPage={nav.showPage}
    />
  );
  return (
    <TooltipProvider delayDuration={300}>
      <SettingsNavigationContext value={nav.navigate}>
        <SettingsCommandLinkContext value={nav.showCommand}>
          <SettingsMemoryLinkContext value={nav.showMemory}>
            <SettingsSubpageContext value={registerSubpage}>
              <SettingsPageHistoryContext value={registerPages}>
                <SettingsUnsavedChangesContext value={unsaved.guard}>
                  <div className="settings-window" data-layout={layout}>
                    {layout === 'sidebar' && (
                      <aside className="settings-sidebar" aria-label={t('nav.navigationLabel')}>
                        <div className="settings-sidebar-surface" aria-hidden="true" />
                        <div className="settings-sidebar-body">
                          {/* Holds the native traffic lights and drags the window. */}
                          <div className="settings-sidebar-strip settings-titlebar" />
                          {navPanel}
                        </div>
                      </aside>
                    )}
                    <main className="settings-content" aria-label={t('window.label')}>
                      <SettingsContentHeader
                        sectionLabel={t(currentSection.labelKey)}
                        subpage={subpage}
                        canGoBack={pages?.canGoBack ?? false}
                        canGoForward={pages?.canGoForward ?? false}
                        disabled={recording}
                        onBack={() => {
                          if (!recording) pages?.back();
                        }}
                        onForward={() => {
                          if (!recording) pages?.forward();
                        }}
                        leading={
                          layout === 'drawer' && (
                            <SettingsDrawer
                              open={drawer !== null}
                              initialFocus={drawer ?? 'section'}
                              onOpenChange={(open) => setDrawer(open ? 'section' : null)}
                              disabled={recording}
                            >
                              {navPanel}
                            </SettingsDrawer>
                          )
                        }
                        trailing={
                          bridge &&
                          snapshot && (
                            <div className="settings-language">
                              <LanguageSelector language={snapshot.language} />
                            </div>
                          )
                        }
                      />
                      <ScrollArea
                        className="settings-content-scroll-area"
                        viewportClassName="[&>div]:flex! [&>div]:flex-col [&>div]:min-h-full"
                        viewportRef={viewport}
                        gutter="none"
                        scrollShadow
                      >
                        <div className="settings-content-scroll">
                          {failed && (
                            <div className="settings-load-error">
                              <p className="settings-inline-error" role="alert">
                                <CircleAlert aria-hidden="true" />
                                {t('window.loadError')}
                              </p>
                              <Button
                                variant="outline"
                                size="sm"
                                aria-disabled={retrying || undefined}
                                aria-busy={retrying || undefined}
                                onClick={retry}
                              >
                                {t('window.retry')}
                              </Button>
                            </div>
                          )}
                          {loading ? (
                            <SettingsPagePlaceholder
                              section={section}
                              hint={resolveSettingsPlaceholderHint(section, nav)}
                              label={t('window.loading')}
                            />
                          ) : (
                            <>
                              {page('permissions', <PermissionsSettings snapshot={snapshot} />)}
                              {page(
                                'privacy',
                                <PrivacySettings snapshot={snapshot} activePage={nav.pageTarget} />,
                              )}
                              {page('computer', <ComputerSettings snapshot={snapshot} />)}
                              {page(
                                'extensions',
                                // Settings › Apps shows this list at its Apps filter.
                                <ServiceSettings
                                  activeItem={nav.extensionTarget}
                                  activePlugin={nav.pluginTarget}
                                  activeReview={nav.reviewTarget}
                                  activeApps={nav.appsTarget}
                                />,
                              )}
                              {page(
                                'providers',
                                <ProviderSettingsForm
                                  snapshot={snapshot}
                                  activePage={nav.pageTarget}
                                />,
                              )}
                              {page(
                                'commands',
                                // A command's "Automate…" opens a new automation that runs it.
                                <SettingsAutomationLinkContext value={nav.showAutomation}>
                                  <CommandSettings
                                    settings={snapshot}
                                    activeCommand={nav.commandTarget}
                                  />
                                </SettingsAutomationLinkContext>,
                              )}
                              {page(
                                'automations',
                                <AutomationSettings
                                  settings={snapshot}
                                  activeTarget={nav.automationTarget}
                                />,
                              )}
                              {page(
                                'memory',
                                // Accepting a skill suggestion opens the skill in Extensions.
                                <SettingsExtensionLinkContext value={nav.showExtension}>
                                  <MemorySettings activeEntry={nav.memoryTarget} />
                                </SettingsExtensionLinkContext>,
                              )}
                              {page('diagnostics', <DiagnosticsSettings />)}
                              {page('about', <AboutSettings />)}
                              {page('agent', <AgentSettings snapshot={snapshot} />)}
                              {page(
                                'general',
                                <GeneralSettings
                                  snapshot={snapshot}
                                  activePage={nav.pageTarget}
                                  onRecordingChange={setRecording}
                                />,
                              )}
                            </>
                          )}
                        </div>
                      </ScrollArea>
                    </main>
                  </div>
                  <SettingsUnsavedChangesDialog
                    open={unsaved.open}
                    onKeepEditing={unsaved.keepEditing}
                    onDiscard={unsaved.discard}
                  />
                  <PluginConsentHost />
                  <ToastHost top={52} />
                </SettingsUnsavedChangesContext>
              </SettingsPageHistoryContext>
            </SettingsSubpageContext>
          </SettingsMemoryLinkContext>
        </SettingsCommandLinkContext>
      </SettingsNavigationContext>
    </TooltipProvider>
  );
}
