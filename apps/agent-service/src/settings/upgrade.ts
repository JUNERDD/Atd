import {
  DEFAULT_COMMAND_TYPING,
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
  DEFAULT_TELEMETRY_CRASH_ENABLED,
  DEFAULT_TELEMETRY_USAGE_ENABLED,
  DEFAULT_TELEMETRY_PERFORMANCE_ENABLED,
  DEFAULT_TELEMETRY_ADVANCED_ENABLED,
  DEFAULT_THEME_SETTING,
  DEFAULT_VIEW_INITIATIVE,
  LONG_SCREENSHOT_CONFIRM_ACTIONS,
  SCREENSHOT_CONFIRM_ACTIONS,
  type SelectionToolbarSettings,
} from '@atd/agent-contracts';

/**
 * Read-side upgrades of a settings file written by an older build: each fills in what that build
 * did not store, so the strict parse in `readStoredSettings` (store.ts) accepts it. The next write
 * stores every field.
 */
export function upgradeSettingsFile(raw: unknown): unknown {
  return withAddedTelemetry(
    withAddedHomeEmpty(
      withAddedLayout(
        withAddedTheme(
          withAddedScreenshotPreferences(
            withAddedResultMarkdown(
              withAddedPanelBackground(
                withAddedTaskPreferences(
                  withAddedVisionModel(
                    withAddedAppearance(
                      withAddedCommandTypingAnimation(
                        withAddedCommandTyping(
                          withAddedOnboarding(withAddedSelectionToolbar(withAddedShortcuts(raw))),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

/** Earlier policies did not disclose per-report retry IDs. Require a fresh opt-in for v3. */
function withAddedTelemetry(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  const consent = (key: string, fallback: boolean) => {
    const value: unknown = Reflect.get(settings, key);
    return 'telemetryConsentVersion' in settings &&
      settings.telemetryConsentVersion === 3 &&
      typeof value === 'boolean'
      ? value
      : fallback;
  };
  return {
    ...file,
    settings: {
      ...settings,
      telemetryConsentVersion: 3,
      telemetryUsageEnabled: consent('telemetryUsageEnabled', DEFAULT_TELEMETRY_USAGE_ENABLED),
      telemetryPerformanceEnabled: consent(
        'telemetryPerformanceEnabled',
        DEFAULT_TELEMETRY_PERFORMANCE_ENABLED,
      ),
      telemetryAdvancedEnabled: consent(
        'telemetryAdvancedEnabled',
        DEFAULT_TELEMETRY_ADVANCED_ENABLED,
      ),
      telemetryCrashEnabled: consent('telemetryCrashEnabled', DEFAULT_TELEMETRY_CRASH_ENABLED),
    },
  };
}

/** A file written before plugins could fill the empty home screen shows the welcome block. */
function withAddedHomeEmpty(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  return { ...file, settings: { homeEmpty: DEFAULT_HOME_EMPTY_SETTING, ...settings } };
}

/** A file written before plugins could arrange UI slots shows every slot's defaults. */
function withAddedLayout(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  return { ...file, settings: { layout: structuredClone(DEFAULT_LAYOUT_SETTING), ...settings } };
}

/** A file written before plugin themes existed keeps the built-in colors. */
function withAddedTheme(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  return { ...file, settings: { theme: structuredClone(DEFAULT_THEME_SETTING), ...settings } };
}

/**
 * Older settings files upgrade legacy `screenshotCopyOnConfirm` into `screenshotConfirmAction`,
 * hide Atd by default, leave the composer override off and open the long screenshot card.
 */
function withAddedScreenshotPreferences(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  const { screenshotCopyOnConfirm: legacyCopyOnConfirm, ...rest } = settings as Record<
    string,
    unknown
  >;
  const screenshotConfirmAction =
    typeof rest.screenshotConfirmAction === 'string' &&
    (SCREENSHOT_CONFIRM_ACTIONS as readonly string[]).includes(rest.screenshotConfirmAction)
      ? rest.screenshotConfirmAction
      : legacyCopyOnConfirm === false
        ? 'attach'
        : DEFAULT_SCREENSHOT_CONFIRM_ACTION;
  const screenshotConfirmInComposer =
    typeof rest.screenshotConfirmInComposer === 'boolean'
      ? rest.screenshotConfirmInComposer
      : DEFAULT_SCREENSHOT_CONFIRM_IN_COMPOSER;
  const longScreenshotConfirmAction =
    typeof rest.longScreenshotConfirmAction === 'string' &&
    (LONG_SCREENSHOT_CONFIRM_ACTIONS as readonly string[]).includes(
      rest.longScreenshotConfirmAction,
    )
      ? rest.longScreenshotConfirmAction
      : DEFAULT_LONG_SCREENSHOT_CONFIRM_ACTION;
  return {
    ...file,
    settings: {
      ...rest,
      screenshotHideAtd:
        typeof rest.screenshotHideAtd === 'boolean'
          ? rest.screenshotHideAtd
          : DEFAULT_SCREENSHOT_HIDE_ATD,
      screenshotConfirmAction,
      screenshotConfirmInComposer,
      longScreenshotConfirmAction,
    },
  };
}

/** A file written before the result Markdown setting existed renders the result cards' Markdown. */
function withAddedResultMarkdown(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  return { ...file, settings: { resultMarkdown: DEFAULT_RESULT_MARKDOWN, ...settings } };
}

/** A file written before the panel background setting existed takes the measured recipe. */
function withAddedPanelBackground(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  return {
    ...file,
    settings: { panelBackground: structuredClone(DEFAULT_PANEL_BACKGROUND), ...settings },
  };
}

/**
 * Older settings take the defaults for view initiative, new-conversation summaries and suggested
 * next steps.
 */
function withAddedTaskPreferences(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  const defaults = {
    viewInitiative: DEFAULT_VIEW_INITIATIVE,
    summaryTitles: DEFAULT_SUMMARY_TITLES,
    nextSteps: DEFAULT_NEXT_STEPS,
    nextStepClick: DEFAULT_NEXT_STEP_CLICK,
  };
  return { ...file, settings: { ...defaults, ...settings } };
}

/** Old settings follow the task model without selecting another connection. */
function withAddedVisionModel(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  return { ...file, settings: { computerVisionModel: null, ...settings } };
}

/**
 * A file written before the appearance settings existed follows the system and shows the glows.
 */
function withAddedAppearance(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  return {
    ...file,
    settings: { appearance: null, glowEffects: DEFAULT_GLOW_EFFECTS, ...settings },
  };
}

/**
 * A file written before the welcome guide existed belongs to someone already using the app, so it
 * keeps the guide dismissed. Files without saved progress keep their existing completion flag.
 * Progress saved before the music toggle was kept resumes with the music on.
 */
function withAddedOnboarding(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  const progress = 'onboardingProgress' in settings ? settings.onboardingProgress : null;
  return {
    ...file,
    settings: {
      onboardingCompleted: true,
      onboardingProgress: null,
      ...settings,
      ...(typeof progress === 'object' && progress !== null
        ? { onboardingProgress: { musicMuted: false, ...progress } }
        : {}),
    },
  };
}

/**
 * A file written before the typing setting existed reads with its default. One written while it
 * chose a rate (`instant`, `slow`, `normal` or `fast`) keeps typing for every rate and pastes at
 * once for `instant`; any other value that is not a switch reads as the default.
 */
function withAddedCommandTyping(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  const stored = 'commandTyping' in settings ? settings.commandTyping : undefined;
  const commandTyping =
    typeof stored === 'boolean' ? stored : stored === 'instant' ? false : DEFAULT_COMMAND_TYPING;
  return { ...file, settings: { ...settings, commandTyping } };
}

/**
 * A file written before the typing animation setting existed reads as never chosen; so does a
 * stored value that is not a switch.
 */
function withAddedCommandTypingAnimation(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  const stored = 'commandTypingAnimation' in settings ? settings.commandTypingAnimation : undefined;
  const commandTypingAnimation = typeof stored === 'boolean' ? stored : null;
  return { ...file, settings: { ...settings, commandTypingAnimation } };
}

/**
 * The selection toolbar starts on, over every app, for selections made while Option is held, and
 * shows itself whole by the pointer.
 */
export const DEFAULT_SELECTION_TOOLBAR: SelectionToolbarSettings = {
  enabled: true,
  excludedApps: [],
  activation: 'hold',
  activationKeys: ['option'],
  showHud: true,
  smallIcon: 'off',
  position: 'pointer',
};

/**
 * A file written before the selection toolbar existed reads with its default; one written before
 * its activation existed keeps its switch and apps and takes the default activation. A single
 * `activationKey`, which development builds briefly stored, becomes a one-key combination.
 */
function withAddedSelectionToolbar(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null) return file;
  const stored = 'selectionToolbar' in settings ? settings.selectionToolbar : {};
  if (typeof stored !== 'object' || stored === null) return file;
  const { activationKey, ...rest } = stored as Record<string, unknown>;
  const selectionToolbar = {
    ...DEFAULT_SELECTION_TOOLBAR,
    ...(activationKey === undefined ? {} : { activationKeys: [activationKey] }),
    ...rest,
  };
  return { ...file, settings: { ...settings, selectionToolbar } };
}

/**
 * A file written before an application shortcut action existed (`captureScreenshot`,
 * `recordScreen`) stores bindings without it; the missing actions take their defaults, so the file
 * still reads and the next write stores every action. Where an added action's default is already
 * in use, the service's start leaves it without keys (`SettingsStore.releaseTakenAddedShortcuts`).
 */
function withAddedShortcuts(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || !('settings' in file)) return file;
  const { settings } = file;
  if (typeof settings !== 'object' || settings === null || !('shortcuts' in settings)) return file;
  const { shortcuts } = settings;
  if (typeof shortcuts !== 'object' || shortcuts === null) return file;
  return { ...file, settings: { ...settings, shortcuts: { ...DEFAULT_SHORTCUTS, ...shortcuts } } };
}
