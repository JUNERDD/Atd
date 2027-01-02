import {
  DEFAULT_COMMAND_TYPING,
  DEFAULT_COMMAND_TYPING_ANIMATION,
  DEFAULT_GLOW_EFFECTS,
  DEFAULT_HOME_EMPTY_SETTING,
  DEFAULT_LAYOUT_SETTING,
  DEFAULT_LONG_SCREENSHOT_CONFIRM_ACTION,
  DEFAULT_NEXT_STEP_CLICK,
  DEFAULT_NEXT_STEPS,
  DEFAULT_PANEL_BACKGROUND,
  DEFAULT_RESULT_MARKDOWN,
  DEFAULT_SCREENSHOT_CONFIRM_ACTION,
  DEFAULT_SCREENSHOT_CONFIRM_IN_COMPOSER,
  DEFAULT_SCREENSHOT_HIDE_ATD,
  DEFAULT_SHORTCUTS,
  DEFAULT_SUMMARY_TITLES,
  DEFAULT_TELEMETRY_ADVANCED_ENABLED,
  DEFAULT_TELEMETRY_CRASH_ENABLED,
  DEFAULT_TELEMETRY_PERFORMANCE_ENABLED,
  DEFAULT_TELEMETRY_USAGE_ENABLED,
  DEFAULT_THEME_SETTING,
  DEFAULT_VIEW_INITIATIVE,
  type PluginThemesResponse,
  type SettingsResponse,
} from '@atd/agent-contracts';
import { DEFAULT_PERMISSION_TIER } from '../client/agent/permission-schema';
import type { LiveProvidersSnapshot } from '../client/providers/live';
import type { ProviderBridge } from '../client/providers/schema';
import type { ProviderService } from '../client/providers/service';
import {
  DEFAULT_SELECTION_TOOLBAR,
  resolveLanguage,
  type SettingsSnapshot,
} from '../client/settings-contract';
import type { CallResult } from '../native-bridge/client';

/**
 * The preferences the shell owns (the panel's placement null until `app.state` answers), whether
 * it holds the app's global shortcuts (null until the panel's first registration answer
 * reaches this window), whether macOS trusts the app for Accessibility and lets it capture the
 * screen (each null until the shell's `accessibility.trust` or `screenRecording.trust` arrives),
 * and whether the mini panel shows and how it opens (null until the shell's first
 * `miniPanel.state`).
 */
export type ShellState = Omit<CallResult<'app.state'>, 'panelPlacement'> & {
  panelPlacement: CallResult<'app.state'>['panelPlacement'] | null;
  shortcutAvailable: boolean | null;
  clipboardShortcutAvailable: boolean | null;
  screenshotShortcutAvailable: boolean | null;
  recordShortcutAvailable: boolean | null;
  accessibilityTrusted: boolean | null;
  screenRecordingTrusted: boolean | null;
  miniPanelShown: boolean | null;
  miniPanelOpenOn: CallResult<'miniPanel.setOpenOn'>['openOn'] | null;
};

export function initialShellState(): ShellState {
  return {
    pinned: false,
    showInDock: false,
    openAtLogin: null,
    // Assumed until the shell answers, so no placement warning flashes at startup.
    widgetsAvailable: true,
    panelPlacement: null,
    shortcutAvailable: null,
    clipboardShortcutAvailable: null,
    screenshotShortcutAvailable: null,
    recordShortcutAvailable: null,
    accessibilityTrusted: null,
    screenRecordingTrusted: null,
    miniPanelShown: null,
    miniPanelOpenOn: null,
  };
}

export function buildSettingsSnapshot(
  live: LiveProvidersSnapshot | null,
  statusesChecked: boolean,
  shared: SettingsResponse | null,
  shell: ShellState,
  pluginThemes: PluginThemesResponse | null,
): SettingsSnapshot {
  const settings = shared?.settings;
  return {
    connections: live?.connections ?? [],
    defaultConnectionId: live?.defaultConnectionId ?? null,
    aliases: live?.aliases ?? [],
    defaultAliasId: live?.defaultAliasId ?? null,
    providersLoaded: live !== null,
    providerStatusesChecked: statusesChecked,
    language: settings?.language ?? resolveLanguage(navigator.language),
    appearance: settings?.appearance ?? null,
    glowEffects: settings?.glowEffects ?? DEFAULT_GLOW_EFFECTS,
    resultMarkdown: settings?.resultMarkdown ?? DEFAULT_RESULT_MARKDOWN,
    panelBackground: structuredClone(settings?.panelBackground ?? DEFAULT_PANEL_BACKGROUND),
    theme: structuredClone(settings?.theme ?? DEFAULT_THEME_SETTING),
    pluginThemes,
    layout: structuredClone(settings?.layout ?? DEFAULT_LAYOUT_SETTING),
    homeEmpty: structuredClone(settings?.homeEmpty ?? DEFAULT_HOME_EMPTY_SETTING),
    computerVisionModel: settings?.computerVisionModel ?? null,
    shortcuts: { ...(settings?.shortcuts ?? DEFAULT_SHORTCUTS) },
    ...shell,
    permissionTier: settings?.permissionTier ?? DEFAULT_PERMISSION_TIER,
    shellAllowlist: [...(settings?.shellAllowlist ?? [])],
    selectionToolbar: structuredClone(settings?.selectionToolbar ?? DEFAULT_SELECTION_TOOLBAR),
    screenshotHideAtd: settings?.screenshotHideAtd ?? DEFAULT_SCREENSHOT_HIDE_ATD,
    screenshotConfirmAction: settings?.screenshotConfirmAction ?? DEFAULT_SCREENSHOT_CONFIRM_ACTION,
    screenshotConfirmInComposer:
      settings?.screenshotConfirmInComposer ?? DEFAULT_SCREENSHOT_CONFIRM_IN_COMPOSER,
    longScreenshotConfirmAction:
      settings?.longScreenshotConfirmAction ?? DEFAULT_LONG_SCREENSHOT_CONFIRM_ACTION,
    commandTyping: settings?.commandTyping ?? DEFAULT_COMMAND_TYPING,
    commandTypingAnimation: settings?.commandTypingAnimation ?? DEFAULT_COMMAND_TYPING_ANIMATION,
    viewInitiative: settings?.viewInitiative ?? DEFAULT_VIEW_INITIATIVE,
    summaryTitles: settings?.summaryTitles ?? DEFAULT_SUMMARY_TITLES,
    nextSteps: settings?.nextSteps ?? DEFAULT_NEXT_STEPS,
    nextStepClick: settings?.nextStepClick ?? DEFAULT_NEXT_STEP_CLICK,
    onboardingCompleted: settings?.onboardingCompleted ?? false,
    telemetryUsageEnabled: settings?.telemetryUsageEnabled ?? DEFAULT_TELEMETRY_USAGE_ENABLED,
    telemetryPerformanceEnabled:
      settings?.telemetryPerformanceEnabled ?? DEFAULT_TELEMETRY_PERFORMANCE_ENABLED,
    telemetryAdvancedEnabled:
      settings?.telemetryAdvancedEnabled ?? DEFAULT_TELEMETRY_ADVANCED_ENABLED,
    telemetryCrashEnabled: settings?.telemetryCrashEnabled ?? DEFAULT_TELEMETRY_CRASH_ENABLED,
  };
}

export function buildProviderBridge(
  providers: ProviderService,
  loginListeners: Set<Parameters<ProviderBridge['onLogin']>[0]>,
): ProviderBridge {
  return {
    catalog: () => providers.catalog(),
    save: (draft) => providers.save(draft),
    setDefault: (id, revision) => providers.setDefault(id, revision),
    setModel: (reference, revision, level) => providers.setModel(reference, revision, level),
    levels: (reference) => providers.levels(reference),
    contexts: (reference) => providers.contexts(reference),
    setContext: (reference, choice, revision) => providers.setContext(reference, choice, revision),
    createAlias: (draft) => providers.createAlias(draft),
    updateAlias: (aliasId, draft) => providers.updateAlias(aliasId, draft),
    removeAlias: (aliasId) => providers.removeAlias(aliasId),
    setDefaultAlias: (defaultAliasId) => providers.setDefaultAlias(defaultAliasId),
    disconnect: (id, revision) => providers.disconnect(id, revision),
    remove: (id, revision) => providers.remove(id, revision),
    refresh: (id) => providers.refresh(id),
    refreshCatalogs: async () => providers.refreshShownCatalogs(),
    checkStatuses: () => providers.checkStatuses(),
    verify: (reference) => providers.verify(reference),
    usage: (id, refresh) => providers.usage(id, refresh),
    login: (id, request) => providers.login.start(id, request),
    answer: (id, promptId, value) => providers.login.answer(id, promptId, value),
    cancel: (id) => providers.login.cancel(id),
    openLink: (id) => providers.login.openLink(id),
    onLogin: (listener) => {
      loginListeners.add(listener);
      return () => loginListeners.delete(listener);
    },
  };
}
