import { readFile } from 'node:fs/promises';
import path from 'node:path';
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
  parse,
  parseShortcutBindings,
  UserSettingsSchema,
  withTakenAddedShortcutsReleased,
  type ShortcutBindingsWire,
  type ShortcutCommand,
  type PatchSettingsRequest,
  type PermissionTier,
  type SelectionToolbarSettings,
  type SettingsResponse,
  type UserSettings,
} from '@atd/agent-contracts';
import { Type, type Static } from 'typebox';
import { atomicWrite } from '../config.js';
import { setUserShellAllowlist } from '../shell-policy.js';
import { DEFAULT_SELECTION_TOOLBAR, upgradeSettingsFile } from './upgrade.js';

const SettingsFileSchema = Type.Object(
  {
    version: Type.Literal(1),
    revision: Type.Integer({ minimum: 1 }),
    /** False while only the legacy allowlist push has written; see `replaceShellAllowlist`. */
    initialized: Type.Boolean(),
    settings: UserSettingsSchema,
  },
  { additionalProperties: false },
);

function settingsFile(root: string): string {
  return path.join(root, 'settings.json');
}

/** The stored settings file, or null while no client has written one. */
export async function readStoredSettings(
  root: string,
): Promise<Static<typeof SettingsFileSchema> | null> {
  let raw: string;
  try {
    raw = await readFile(settingsFile(root), 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
  return parse(SettingsFileSchema, upgradeSettingsFile(JSON.parse(raw)));
}

/**
 * The fields `request` writes, with the typing animation turned on alongside the typing effect's
 * first turn-on: while the animation was never chosen (`previous` null) and the request does not
 * choose it, turning typing on takes the animation with it. A user who chose the animation, on or
 * off, keeps the choice.
 */
export function withFirstTypingAnimation(
  previous: Pick<UserSettings, 'commandTyping' | 'commandTypingAnimation'>,
  fields: Omit<PatchSettingsRequest, 'onlyIfUninitialized'>,
): Omit<PatchSettingsRequest, 'onlyIfUninitialized'> {
  const turnsTypingOn = fields.commandTyping === true && !previous.commandTyping;
  if (!turnsTypingOn || previous.commandTypingAnimation !== null) return fields;
  if (fields.commandTypingAnimation !== undefined) return fields;
  return { ...fields, commandTypingAnimation: true };
}

/** The settings a shortcut can collide with: the application bindings and the toolbar's gesture. */
export interface ShortcutHolders {
  shortcuts: ShortcutBindingsWire;
  selectionToolbar: SelectionToolbarSettings;
}

/** The holders in effect for `settings`, null bindings reading as the defaults. */
function shortcutHolders(
  settings: Pick<UserSettings, 'shortcuts' | 'selectionToolbar'>,
): ShortcutHolders {
  return {
    shortcuts: settings.shortcuts ?? DEFAULT_SHORTCUTS,
    selectionToolbar: settings.selectionToolbar,
  };
}

/** Listener notified after `SettingsStore` commits a settings change or dev import. */
export type SettingsChangeListener = (
  settings: UserSettings,
  previous: UserSettings,
) => void | Promise<void>;

/**
 * The user settings every client shares (`settings.json` in the data dir). A missing file means
 * no client has written settings yet: the store answers defaults with `initialized: false`, so
 * the first desktop client can seed it from the settings it kept before the service owned them.
 * The shell policy mirrors the stored allowlist on load and on every write.
 */
export class SettingsStore {
  private chain: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<SettingsChangeListener>();

  private constructor(
    private readonly file: string,
    private state: SettingsResponse,
  ) {
    setUserShellAllowlist(state.settings.shellAllowlist);
  }

  /** `defaultTier` is the operator's `--tier`, the new-task tier until a client picks one. */
  static async load(root: string, defaultTier: PermissionTier): Promise<SettingsStore> {
    const file = settingsFile(root);
    const stored = await readStoredSettings(root);
    if (!stored) {
      const settings: UserSettings = {
        language: null,
        appearance: null,
        glowEffects: DEFAULT_GLOW_EFFECTS,
        resultMarkdown: DEFAULT_RESULT_MARKDOWN,
        panelBackground: structuredClone(DEFAULT_PANEL_BACKGROUND),
        theme: structuredClone(DEFAULT_THEME_SETTING),
        layout: structuredClone(DEFAULT_LAYOUT_SETTING),
        homeEmpty: DEFAULT_HOME_EMPTY_SETTING,
        summaryTitles: DEFAULT_SUMMARY_TITLES,
        computerVisionModel: null,
        permissionTier: defaultTier,
        shellAllowlist: [],
        shortcuts: null,
        selectionToolbar: structuredClone(DEFAULT_SELECTION_TOOLBAR),
        screenshotHideAtd: DEFAULT_SCREENSHOT_HIDE_ATD,
        screenshotConfirmAction: DEFAULT_SCREENSHOT_CONFIRM_ACTION,
        screenshotConfirmInComposer: DEFAULT_SCREENSHOT_CONFIRM_IN_COMPOSER,
        longScreenshotConfirmAction: DEFAULT_LONG_SCREENSHOT_CONFIRM_ACTION,
        commandTyping: DEFAULT_COMMAND_TYPING,
        commandTypingAnimation: null,
        viewInitiative: DEFAULT_VIEW_INITIATIVE,
        nextSteps: DEFAULT_NEXT_STEPS,
        nextStepClick: DEFAULT_NEXT_STEP_CLICK,
        onboardingCompleted: false,
        onboardingProgress: null,
        telemetryConsentVersion: 3 as const,
        telemetryUsageEnabled: DEFAULT_TELEMETRY_USAGE_ENABLED,
        telemetryPerformanceEnabled: DEFAULT_TELEMETRY_PERFORMANCE_ENABLED,
        telemetryAdvancedEnabled: DEFAULT_TELEMETRY_ADVANCED_ENABLED,
        telemetryCrashEnabled: DEFAULT_TELEMETRY_CRASH_ENABLED,
      };
      return new SettingsStore(file, { settings, revision: 0, initialized: false });
    }
    return new SettingsStore(file, {
      settings: stored.settings,
      revision: stored.revision,
      initialized: stored.initialized,
    });
  }

  /**
   * What a command shortcut can collide with in the settings: the application shortcuts and the
   * selection toolbar's activation in effect, read from the file the live store writes
   * atomically, for callers that load stores per call (the Agent's `command` tool) and hold no
   * instance.
   */
  static async readShortcutHolders(root: string): Promise<ShortcutHolders> {
    const settings = (await readStoredSettings(root))?.settings;
    return settings
      ? shortcutHolders(settings)
      : { shortcuts: DEFAULT_SHORTCUTS, selectionToolbar: DEFAULT_SELECTION_TOOLBAR };
  }

  current(): SettingsResponse {
    return structuredClone(this.state);
  }

  /** Subscribes to persisted patches and development imports; returns an unsubscribe callback. */
  onChange(listener: SettingsChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** The dev import already committed this validated snapshot while route writes were excluded. */
  acceptImported(snapshot: SettingsResponse): void {
    const previous = this.state.settings;
    this.state = structuredClone(snapshot);
    setUserShellAllowlist(snapshot.settings.shellAllowlist);
    for (const listener of this.listeners) {
      try {
        void Promise.resolve(
          listener(structuredClone(this.state.settings), structuredClone(previous)),
        ).catch(() => undefined);
      } catch {
        // An import has already committed on disk; listener failures must not roll back renames.
      }
    }
  }

  /** Tier a task created now freezes. */
  newTaskTier(): PermissionTier {
    return this.state.settings.permissionTier;
  }

  /**
   * Applies a settings patch. Application bindings it sets are validated for this machine's
   * platform (the desktop there registers them) and stored canonical. A patch that sets the
   * bindings or the selection toolbar, whose `toggle` gesture can hold a double-tap, then has
   * `checkShortcuts` see both as in effect before and after it, inside the write order; it throws
   * to refuse.
   */
  patch(
    request: PatchSettingsRequest,
    checkShortcuts: (next: ShortcutHolders, previous: ShortcutHolders) => Promise<void>,
  ): Promise<SettingsResponse> {
    return this.serialize(async () => {
      if (request.onlyIfUninitialized && this.state.initialized) return this.current();
      if (
        (request.telemetryUsageEnabled ||
          request.telemetryCrashEnabled ||
          request.telemetryAdvancedEnabled ||
          request.telemetryPerformanceEnabled) &&
        (request.telemetryConsentVersion !== 3 || request.onlyIfUninitialized)
      ) {
        throw new TypeError(
          'Invalid request: telemetry needs explicit consent to the current policy.',
        );
      }
      const { onlyIfUninitialized: _seed, ...fields } = request;
      void _seed;
      if (fields.shortcuts)
        fields.shortcuts = parseShortcutBindings(fields.shortcuts, process.platform);
      if (fields.shortcuts !== undefined || fields.selectionToolbar !== undefined)
        await checkShortcuts(
          shortcutHolders({ ...this.state.settings, ...fields }),
          shortcutHolders(this.state.settings),
        );
      return this.write(
        { ...this.state.settings, ...withFirstTypingAnimation(this.state.settings, fields) },
        true,
      );
    });
  }

  /**
   * Leaves each application action an upgrade added without keys where they are already in use
   * (`withTakenAddedShortcutsReleased` against `commands`: the stored ones and the plugin commands
   * holding accepted keys), so the action never takes them from an older binding or command
   * shortcut. The service's start runs it once the
   * commands are known; it writes only on a change and leaves `initialized` as it was.
   */
  releaseTakenAddedShortcuts(commands: ReadonlyArray<ShortcutCommand>): Promise<SettingsResponse> {
    return this.serialize(() => {
      const { settings } = this.state;
      const current = settings.shortcuts ?? DEFAULT_SHORTCUTS;
      const next = withTakenAddedShortcutsReleased(current, commands, process.platform);
      if (next === current) return this.current();
      return this.write({ ...settings, shortcuts: next }, this.state.initialized);
    });
  }

  /**
   * `PUT /v1/settings/shell-allowlist`, which desktop builds from before the service owned
   * settings send on every connection. It persists the list but leaves `initialized` as it was,
   * so the one-time seed of the other settings still runs.
   */
  replaceShellAllowlist(entries: string[]): Promise<SettingsResponse> {
    return this.serialize(() =>
      this.write({ ...this.state.settings, shellAllowlist: entries }, this.state.initialized),
    );
  }

  /** Writes are serialized so concurrent clients cannot interleave a read-modify-write. */
  private serialize(action: () => Promise<SettingsResponse> | SettingsResponse) {
    const pending = this.chain.then(action);
    this.chain = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }

  private async write(next: UserSettings, initialized: boolean): Promise<SettingsResponse> {
    const settings = parse(UserSettingsSchema, next);
    const previous = this.state.settings;
    const revision = this.state.revision + 1;
    await atomicWrite(this.file, { version: 1, revision, initialized, settings });
    this.state = { settings, revision, initialized };
    setUserShellAllowlist(settings.shellAllowlist);
    if (this.listeners.size > 0) {
      await Promise.allSettled(
        [...this.listeners].map((listener) =>
          Promise.resolve().then(() =>
            listener(structuredClone(settings), structuredClone(previous)),
          ),
        ),
      );
    }
    return this.current();
  }
}
