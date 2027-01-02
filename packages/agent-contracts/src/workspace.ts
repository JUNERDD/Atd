import { Type, type Static } from 'typebox';
import { AppEventChannelSchema } from './apps.js';
import { PermissionTierSchema } from './confirms.js';
import { Identifier } from './identifiers.js';
import { ShellAllowlistSchema } from './shell.js';
import { NextStepClickSchema } from './next-steps.js';
import { PanelBackgroundSchema } from './panel-background.js';
import { ThemeSettingSchema } from './plugin-theme.js';
import {
  HomeEmptySettingSchema,
  PluginOpenContextSchema,
  PluginOpenTargetSchema,
} from './plugin-ui-targets.js';
import {
  LongScreenshotConfirmActionSchema,
  ScreenshotConfirmActionSchema,
} from './screenshot-preferences.js';
import { SelectionToolbarSettingsSchema } from './selection-toolbar.js';
import { ModelSelectionSchema } from './task.js';
import { LayoutSettingSchema } from './ui-slots.js';
import { ViewInitiativeSchema } from './views.js';

/**
 * Workspace-level contracts every client shares: the user settings the service owns, the browser
 * session handshake, and the stream frame that tells clients which shared data changed.
 */

/** Languages the clients ship translations for. English is the source language. */
export const APP_LANGUAGES = ['en', 'zh-CN'] as const;
/** Kept literal so the static type stays a union; update it together with `APP_LANGUAGES`. */
export type AppLanguage = (typeof APP_LANGUAGES)[number];
export const AppLanguageSchema = Type.Union([Type.Literal('en'), Type.Literal('zh-CN')]);

/** Color schemes a user can pin; an unset `appearance` follows the system. */
export const APP_APPEARANCES = ['light', 'dark'] as const;
/** Kept literal so the static type stays a union; update it together with `APP_APPEARANCES`. */
export type AppAppearance = (typeof APP_APPEARANCES)[number];
export const AppAppearanceSchema = Type.Union([Type.Literal('light'), Type.Literal('dark')]);

/**
 * Maps an OS or browser locale such as `zh-Hans-CN` to the nearest shipped language; clients and
 * the service resolve an unset `language` setting through it, so they agree.
 */
export function resolveLanguage(locale: string): AppLanguage {
  return locale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

const AcceleratorSchema = Type.String({ minLength: 1, maxLength: 100 });
/** An action an upgrade added (`ADDED_SHORTCUT_ACTIONS`), which may have no keys (''). */
const AddedAcceleratorSchema = Type.Union([AcceleratorSchema, Type.Literal('')]);

/**
 * Application shortcut bindings. The accelerator grammar lives in `shortcuts.ts`; clients validate
 * it before saving, and the desktop owns global registration.
 */
export const ShortcutBindingsSchema = Type.Object(
  {
    togglePanel: AcceleratorSchema,
    openClipboard: AddedAcceleratorSchema,
    captureScreenshot: AcceleratorSchema,
    recordScreen: AddedAcceleratorSchema,
    cycleModelAlias: AddedAcceleratorSchema,
    newConversation: AcceleratorSchema,
    openSettings: AcceleratorSchema,
    sendMessage: AcceleratorSchema,
    newLine: AcceleratorSchema,
  },
  { additionalProperties: false },
);
export type ShortcutBindingsWire = Static<typeof ShortcutBindingsSchema>;

/** Stable step IDs, shared by the saved welcome guide and its renderer. */
export const ONBOARDING_STEPS = [
  'welcome',
  'hotkey',
  'selection',
  'screenshot',
  'provider',
  'features',
  'finish',
] as const;
export type OnboardingStepId = (typeof ONBOARDING_STEPS)[number];
const OnboardingStepSchema = Type.Union([
  Type.Literal('welcome'),
  Type.Literal('hotkey'),
  Type.Literal('selection'),
  Type.Literal('screenshot'),
  Type.Literal('provider'),
  Type.Literal('features'),
  Type.Literal('finish'),
]);

/**
 * Permissions and provider readiness are always read live; only the hotkey try-out and the music
 * toggle are kept, so a resumed guide continues as it was left.
 */
export const OnboardingProgressSchema = Type.Object(
  {
    step: Type.Union([Type.Literal('intro'), OnboardingStepSchema]),
    furthest: OnboardingStepSchema,
    hotkeyTested: Type.Boolean(),
    musicMuted: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type OnboardingProgress = Static<typeof OnboardingProgressSchema>;

/** Enable summary titles for new conversations whose initial request needs one. */
export const DEFAULT_SUMMARY_TITLES = true;

/** Show the app's decorative glows and shimmering running text until the user turns them off. */
export const DEFAULT_GLOW_EFFECTS = true;

/** Render Markdown in the floating result cards until the user turns it off. */
export const DEFAULT_RESULT_MARKDOWN = true;

/** Opt-in aggregate usage telemetry stays disabled until the user turns it on. */
export const DEFAULT_TELEMETRY_USAGE_ENABLED = false;
export const DEFAULT_TELEMETRY_PERFORMANCE_ENABLED = false;
export const DEFAULT_TELEMETRY_ADVANCED_ENABLED = false;

/** Opt-in aggregate crash reporting stays disabled until the user turns it on. */
export const DEFAULT_TELEMETRY_CRASH_ENABLED = false;

/**
 * Settings every client applies the same way. `language: null` means the client resolves one
 * from its locale; `appearance: null` follows the system's light or dark scheme; `shortcuts: null`
 * means the defaults.
 */
export const UserSettingsSchema = Type.Object(
  {
    language: Type.Union([AppLanguageSchema, Type.Null()]),
    appearance: Type.Union([AppAppearanceSchema, Type.Null()]),
    /**
     * Whether the app shows its decorative glows (the flowing light while a reply is awaited, the
     * HUD's and mini panel's working light) and shimmers running text (`DEFAULT_GLOW_EFFECTS`).
     */
    glowEffects: Type.Boolean(),
    /**
     * Whether the floating result cards (the command island's answer and review cards, and the
     * capture, recording and long screenshot results) render their text as Markdown rather than
     * plain text (`DEFAULT_RESULT_MARKDOWN`).
     */
    resultMarkdown: Type.Boolean(),
    /** The panel's and floating surfaces' fill and glass (`DEFAULT_PANEL_BACKGROUND`). */
    panelBackground: PanelBackgroundSchema,
    /** The color theme: built-in or an installed plugin's (`DEFAULT_THEME_SETTING`). */
    theme: ThemeSettingSchema,
    /** What each UI slot shows and in what order (`LayoutSetting`, `DEFAULT_LAYOUT_SETTING`). */
    layout: LayoutSettingSchema,
    /**
     * The plugin view or surface that fills the home screen's empty state; null for the built-in
     * welcome block (`DEFAULT_HOME_EMPTY_SETTING`).
     */
    homeEmpty: HomeEmptySettingSchema,
    /** Summarize lengthy or structured initial requests; short plain requests keep direct titles. */
    summaryTitles: Type.Boolean(),
    /** Null follows the current task model; a selection is only for read-only screen analysis. */
    computerVisionModel: Type.Union([ModelSelectionSchema, Type.Null()]),
    /** Tier a new task freezes at creation; existing tasks keep their own. */
    permissionTier: PermissionTierSchema,
    /** The user shell allowlist, in the user's order; the operator env list is never included. */
    shellAllowlist: ShellAllowlistSchema,
    shortcuts: Type.Union([ShortcutBindingsSchema, Type.Null()]),
    selectionToolbar: SelectionToolbarSettingsSchema,
    screenshotHideAtd: Type.Boolean(),
    /** Toolbar ✓ confirm action for screenshots (`DEFAULT_SCREENSHOT_CONFIRM_ACTION`). */
    screenshotConfirmAction: ScreenshotConfirmActionSchema,
    /** Whether `screenshotConfirmAction` applies to composer `+ › Screenshot` (`DEFAULT_SCREENSHOT_CONFIRM_IN_COMPOSER`). */
    screenshotConfirmInComposer: Type.Boolean(),
    /** Done action in long screenshot (`DEFAULT_LONG_SCREENSHOT_CONFIRM_ACTION`). */
    longScreenshotConfirmAction: LongScreenshotConfirmActionSchema,
    /**
     * Whether write-back command answers are typed into other apps rather than pasted at once
     * (`DEFAULT_COMMAND_TYPING`).
     */
    commandTyping: Type.Boolean(),
    /**
     * Whether written-back answers leave a trace over the field as they land, typed or pasted at
     * once; null while the user never chose, which reads as `DEFAULT_COMMAND_TYPING_ANIMATION` until
     * the typing effect is first turned on and takes the animation with it.
     */
    commandTypingAnimation: Type.Union([Type.Boolean(), Type.Null()]),
    /** How readily the agent shows interactive views (`VIEW_INITIATIVES`); runs freeze it. */
    viewInitiative: ViewInitiativeSchema,
    /** Whether a normally completed run gets suggested next steps (`DEFAULT_NEXT_STEPS`). */
    nextSteps: Type.Boolean(),
    /** What a click on a suggested follow-up does (`DEFAULT_NEXT_STEP_CLICK`). */
    nextStepClick: NextStepClickSchema,
    /** The user explicitly finished or dismissed the welcome guide. */
    onboardingCompleted: Type.Boolean(),
    /** An interrupted guide resumes here; null starts with the intro. */
    onboardingProgress: Type.Union([OnboardingProgressSchema, Type.Null()]),
    /** Policy covering the four independent opt-ins and the per-report retry ID. */
    telemetryConsentVersion: Type.Literal(3),
    telemetryUsageEnabled: Type.Boolean(),
    telemetryPerformanceEnabled: Type.Boolean(),
    telemetryAdvancedEnabled: Type.Boolean(),
    /** Opt-in aggregate crash reporting (`DEFAULT_TELEMETRY_CRASH_ENABLED`). */
    telemetryCrashEnabled: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type UserSettings = Static<typeof UserSettingsSchema>;

/**
 * `initialized` stays false until some client writes settings, so the first desktop client can
 * seed the service from the settings it stored before the service owned them.
 */
export const SettingsResponseSchema = Type.Object(
  {
    settings: UserSettingsSchema,
    revision: Type.Integer({ minimum: 0 }),
    initialized: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type SettingsResponse = Static<typeof SettingsResponseSchema>;

/** `PATCH /v1/settings`: listed fields replace the stored ones. */
export const PatchSettingsRequestSchema = Type.Object(
  {
    language: Type.Optional(Type.Union([AppLanguageSchema, Type.Null()])),
    appearance: Type.Optional(Type.Union([AppAppearanceSchema, Type.Null()])),
    glowEffects: Type.Optional(Type.Boolean()),
    resultMarkdown: Type.Optional(Type.Boolean()),
    panelBackground: Type.Optional(PanelBackgroundSchema),
    theme: Type.Optional(ThemeSettingSchema),
    layout: Type.Optional(LayoutSettingSchema),
    homeEmpty: Type.Optional(HomeEmptySettingSchema),
    summaryTitles: Type.Optional(Type.Boolean()),
    computerVisionModel: Type.Optional(Type.Union([ModelSelectionSchema, Type.Null()])),
    permissionTier: Type.Optional(PermissionTierSchema),
    shellAllowlist: Type.Optional(ShellAllowlistSchema),
    shortcuts: Type.Optional(Type.Union([ShortcutBindingsSchema, Type.Null()])),
    selectionToolbar: Type.Optional(SelectionToolbarSettingsSchema),
    screenshotHideAtd: Type.Optional(Type.Boolean()),
    screenshotConfirmAction: Type.Optional(ScreenshotConfirmActionSchema),
    screenshotConfirmInComposer: Type.Optional(Type.Boolean()),
    longScreenshotConfirmAction: Type.Optional(LongScreenshotConfirmActionSchema),
    commandTyping: Type.Optional(Type.Boolean()),
    commandTypingAnimation: Type.Optional(Type.Boolean()),
    viewInitiative: Type.Optional(ViewInitiativeSchema),
    nextSteps: Type.Optional(Type.Boolean()),
    nextStepClick: Type.Optional(NextStepClickSchema),
    onboardingCompleted: Type.Optional(Type.Boolean()),
    onboardingProgress: Type.Optional(Type.Union([OnboardingProgressSchema, Type.Null()])),
    /** Only clients displaying the current disclosure may enable collection. */
    telemetryConsentVersion: Type.Optional(Type.Literal(3)),
    telemetryUsageEnabled: Type.Optional(Type.Boolean()),
    telemetryPerformanceEnabled: Type.Optional(Type.Boolean()),
    telemetryAdvancedEnabled: Type.Optional(Type.Boolean()),
    telemetryCrashEnabled: Type.Optional(Type.Boolean()),
    /** Seeding: apply only while the settings are uninitialized, else answer the current ones. */
    onlyIfUninitialized: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type PatchSettingsRequest = Static<typeof PatchSettingsRequestSchema>;

/** Subprotocol every stream client offers; the service selects it on upgrade. */
export const STREAM_PROTOCOL = 'ai.v1';
/** Prefix of the subprotocol that carries the service token (`WebSocket` cannot set headers). */
export const STREAM_AUTH_PROTOCOL_PREFIX = 'ai.auth.';

export const InvalidateScopeSchema = Type.Union([
  Type.Literal('settings'),
  Type.Literal('commands'),
  Type.Literal('providers'),
  /** Skills, roles, subagents, built-ins and MCP servers. */
  Type.Literal('extensions'),
  Type.Literal('memory'),
  /** A task's title or tier changed; `taskId` names it. */
  Type.Literal('task'),
  /** A task was deleted; `taskId` names it. */
  Type.Literal('task.deleted'),
  /** Any user app, version, grant or pending consent changed (`/v1/apps`). */
  Type.Literal('apps'),
  /** The saved website grants for paired Chrome profiles changed. */
  Type.Literal('chromeSites'),
  /**
   * The widget catalog, a widget snapshot or the launcher's app list changed
   * (`/v1/widgets/snapshots`).
   */
  Type.Literal('widgets'),
  /**
   * An automation, its status or run history, the global pause, or the pending notices changed
   * (`/v1/automations`, `/v1/automation-notices`).
   */
  Type.Literal('automations'),
  /** The pending task notices changed (`/v1/task-notices`); only the shell reads them. */
  Type.Literal('taskNotices'),
  /** The pending plugin notices changed (`/v1/plugin-notices`); only the shell reads them. */
  Type.Literal('pluginNotices'),
  /** A plugin's menu bar status item changed (`/v1/status-items`). */
  Type.Literal('statusItems'),
  /**
   * A plugin consent or waiting consent request changed (`/v1/plugins/:id/permissions`,
   * `/v1/plugin-consents/pending`); settings windows reload them and show new requests.
   */
  Type.Literal('pluginConsents'),
  /** An add-on's install state changed (`/v1/addons`): a phase, the active install or an error. */
  Type.Literal('addons'),
  /**
   * What `/v1/ui/contributions` serves changed: a plugin, a command, or the `layout` or `language`
   * setting.
   */
  Type.Literal('contributions'),
  /**
   * A plugin asked its open views to reload (`views.refresh`); hosts send their open views of
   * that plugin a `refresh` event. `pluginId` names it.
   */
  Type.Literal('pluginViews'),
  /**
   * A channel of a plugin with an active embedded surface has a new value
   * (`/v1/plugins/:id/channels/:channel`); `pluginId` and `channel` name it.
   */
  Type.Literal('pluginSurfaces'),
  /**
   * A plugin runtime opened its own view or surface (`ui.open`) during a command the user started;
   * `pluginId`, `target` and `context` describe it. Only the panel window acts on it.
   */
  Type.Literal('pluginOpen'),
]);
export type InvalidateScope = Static<typeof InvalidateScopeSchema>;

/**
 * Stream frame sent to every connection after shared data changed, whoever changed it. Clients
 * reload the named scope over HTTP; the frame carries no data so it cannot go stale.
 */
export const InvalidateFrameSchema = Type.Object(
  {
    type: Type.Literal('invalidate'),
    scope: InvalidateScopeSchema,
    taskId: Type.Optional(Identifier),
    /** The plugin a `pluginViews`, `pluginSurfaces` or `pluginOpen` frame is about. */
    pluginId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    /** The channel a `pluginSurfaces` frame names. */
    channel: Type.Optional(AppEventChannelSchema),
    /** What a `pluginOpen` frame opens, one of the plugin's own. */
    target: Type.Optional(PluginOpenTargetSchema),
    /** What a `pluginOpen` frame's view or surface acts on. */
    context: Type.Optional(PluginOpenContextSchema),
  },
  { additionalProperties: false },
);
export type InvalidateFrame = Static<typeof InvalidateFrameSchema>;
