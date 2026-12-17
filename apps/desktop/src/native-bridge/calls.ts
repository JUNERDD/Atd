/**
 * Calls of the native bridge (`contract.ts`): the JS → Swift requests Swift answers, with the
 * schemas their params and results use; the file calls and their records live in `file-calls.ts`,
 * the window and app presence calls in `window-calls.ts`, the command options in
 * `command-options.ts`, the app's identity and updates in `update-calls.ts`, the selection
 * toolbar's in `selection-toolbar-calls.ts`, the capture overlay's in `capture-calls.ts`, the
 * questions about a screen recording in `recording-calls.ts`, and the plugin menu bar items in
 * `status-item-calls.ts`.
 * Like the rest of the contract, the export script loads this file with Node's type stripping, so
 * it imports nothing but TypeBox and its sibling contract files (by their `.ts` names) and uses only
 * erasable TypeScript syntax.
 */
import { Type, type TSchema } from 'typebox';
import { NativeCaptureCalls } from './capture-calls.ts';
import { CaptureResultSchema, NativeCaptureTextCalls } from './capture-text-calls.ts';
import { NativeChromeCalls } from './chrome-calls.ts';
import { NativeCommandOptionsCalls } from './command-options.ts';
import { NativeComputerCalls } from './computer-calls.ts';
import { NativeComputerPreviewCalls } from './computer-preview-calls.ts';
import {
  BundlePreviewFileSchema,
  DecisionRingSummarySchema,
  NativeDiagnosticsCalls,
  RendererBreadcrumbsPayloadSchema,
  ShellDoctorCheckSchema,
} from './diagnostics-calls.ts';
import { NativeFileCalls } from './file-calls.ts';
import { NativeNotificationCalls } from './notification-calls.ts';
import { NativePanelModalCalls } from './panel-modal-calls.ts';
import { NativePluginSurfaceCalls } from './plugin-surface-calls.ts';
import { NativeRecordingCalls } from './recording-calls.ts';
import { NativeSelectionToolbarCalls } from './selection-toolbar-calls.ts';
import { NativeShortcutRecordingCalls } from './shortcut-recording.ts';
import { NativeStatusItemCalls } from './status-item-calls.ts';
import { NativeTextCalls } from './text-calls.ts';
import { NativeUpdateCalls } from './update-calls.ts';
import { NativeVoiceCalls } from './voice-calls.ts';
import { NativeWindowCalls } from './window-calls.ts';
import { Empty, MAX_CAPTURE_LENGTH, MAX_NATIVE_TEXT_LENGTH, Text } from './primitives.ts';

export { CaptureResultSchema };
export {
  BundlePreviewFileSchema,
  DecisionRingSummarySchema,
  RendererBreadcrumbsPayloadSchema,
  ShellDoctorCheckSchema,
};
export {
  MAX_SAVE_PNG_BASE64_LENGTH,
  NativeFileRefSchema,
  NativeFolderRefSchema,
  SaveContentSchema,
} from './file-calls.ts';
export type { SaveContent } from './file-calls.ts';

/**
 * Reserved registration ids: the panel toggle, the screenshot and the screen recording. Every
 * other registration is a command shortcut registered under its own id (agent-contracts
 * `CommandShortcut.id`, never one of these or a command id); the page maps it back to its command
 * when `shortcut.command` fires. The shell's hot-key mapping (`SummonTrigger`) reads these ids
 * from the generated contract.
 */
export const PANEL_SHORTCUT_ID = 'togglePanel';
export const SCREENSHOT_SHORTCUT_ID = 'captureScreenshot';
export const RECORD_SHORTCUT_ID = 'recordScreen';

/** The most registrations `shortcuts.set` takes: the three above plus the command shortcuts. */
export const MAX_SHORTCUT_REGISTRATIONS = 256;

export const ShortcutRegistrationSchema = Type.Object(
  {
    /** A reserved id (`togglePanel`, …) or the id of a command shortcut (`CommandShortcut.id`). */
    id: Type.String({ minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_-]+$' }),
    /** Electron accelerator grammar (`CommandOrControl+Shift+Space`), converted by Swift. */
    accelerator: Type.String({ minLength: 1, maxLength: 100 }),
  },
  { additionalProperties: false },
);

export const ShortcutResultSchema = Type.Union([
  Type.Object(
    { id: Type.String(), registered: Type.Literal(true) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      id: Type.String(),
      registered: Type.Literal(false),
      /** `unavailable`: the OS or another app holds it; `invalid`: Swift cannot express it. */
      reason: Type.Union([Type.Literal('unavailable'), Type.Literal('invalid')]),
    },
    { additionalProperties: false },
  ),
]);

/**
 * agent-contracts `McpServerIdSchema` as one pattern: an `Identifier`, or plugin-kit's qualified
 * name (`<plugin>:<server>`, whose pattern bounds it to 193 characters).
 */
const MCP_SERVER_ID_PATTERN =
  '^(?:[a-zA-Z0-9_-]{1,128}|(?:[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?:)?[A-Za-z0-9][A-Za-z0-9_-]{0,127})$';

/** plugin-kit `PLUGIN_NAME_PATTERN`, repeated because this file imports only TypeBox. */
const PLUGIN_ID_PATTERN = '^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$';

/**
 * Mirrors agent-contracts `McpApprovalRequestResultSchema`; the native host returns it as that
 * type, so type checking catches a drift.
 */
const ApprovalRequestResultSchema = Type.Union([
  Type.Object({ approved: Type.Literal(true) }, { additionalProperties: false }),
  Type.Object(
    {
      approved: Type.Literal(false),
      /** `busy`: another native dialog is already showing. */
      reason: Type.Union([
        Type.Literal('cancelled'),
        Type.Literal('changed'),
        Type.Literal('unavailable'),
        Type.Literal('busy'),
      ]),
    },
    { additionalProperties: false },
  ),
]);

/** Input text limit shared with clipboard capture and the service's command input. */
export { MAX_CAPTURE_LENGTH };

/**
 * A rectangle in CSS pixels from the web view's top-left corner (what `getBoundingClientRect()`
 * reports in a page that is not scrolled inside the web view); Swift converts it to view points.
 */
const AnchorRectSchema = Type.Object(
  {
    x: Type.Number(),
    y: Type.Number(),
    width: Type.Number({ minimum: 0 }),
    height: Type.Number({ minimum: 0 }),
  },
  { additionalProperties: false },
);

/**
 * Calls: JS → Swift requests that Swift answers with a `result` carrying `result`, or an `error`
 * whose message the page shows as is.
 */
export const NativeCalls = {
  ...NativeWindowCalls,
  /**
   * Replaces the whole set of global shortcuts. Swift registers the difference and reports every
   * item. `selectionWanted`: an enabled command reads the selection, so each summon that shows the
   * panel captures the selection first (otherwise the stash is cleared).
   */
  'shortcuts.set': {
    params: Type.Object(
      {
        registrations: Type.Array(ShortcutRegistrationSchema, {
          maxItems: MAX_SHORTCUT_REGISTRATIONS,
        }),
        selectionWanted: Type.Boolean(),
      },
      { additionalProperties: false },
    ),
    result: Type.Object(
      { results: Type.Array(ShortcutResultSchema, { maxItems: MAX_SHORTCUT_REGISTRATIONS }) },
      { additionalProperties: false },
    ),
  },
  /**
   * Takes the selection Swift stashed at the last summon (never a live read): read through
   * Accessibility, or by a simulated ⌘C where Accessibility shows none.
   */
  capture: {
    params: Type.Object({ source: Type.Literal('selection') }, { additionalProperties: false }),
    result: Type.Union([
      Type.Object(
        {
          ok: Type.Literal(true),
          text: Type.String({ minLength: 1, maxLength: MAX_CAPTURE_LENGTH }),
          capturedAt: Type.String({ maxLength: 64 }),
        },
        { additionalProperties: false },
      ),
      Type.Object(
        {
          ok: Type.Literal(false),
          /** Not trusted for Accessibility, nothing selected, or over `MAX_CAPTURE_LENGTH`. */
          reason: Type.Union([
            Type.Literal('notTrusted'),
            Type.Literal('noSelection'),
            Type.Literal('tooLong'),
          ]),
        },
        { additionalProperties: false },
      ),
    ]),
  },
  'clipboard.read': {
    params: Empty,
    result: Type.Object({ text: Type.String() }, { additionalProperties: false }),
  },
  'clipboard.write': {
    params: Type.Object({ text: Text(1000000) }, { additionalProperties: false }),
    result: Empty,
  },
  ...NativeCaptureCalls,
  /**
   * Shows the system share picker for `text`, anchored to `anchor` in the window the call came
   * from. Resolves as soon as the picker is shown; whether the user picks a service or dismisses
   * it is not reported. Rejects when the text is blank or the web view is not in a window.
   */
  'share.text': {
    params: Type.Object(
      {
        text: Type.String({ minLength: 1, maxLength: MAX_NATIVE_TEXT_LENGTH }),
        anchor: AnchorRectSchema,
      },
      { additionalProperties: false },
    ),
    result: Empty,
  },
  /**
   * Reads `text` aloud, replacing any speech in progress. Resolves once speech is queued, not when
   * it ends: the `speech.state` event reports when it starts and ends. The voice follows the
   * text's dominant language and falls back to the system voice. Rejects when the text is blank.
   */
  'speech.speak': {
    params: Type.Object(
      {
        text: Type.String({ minLength: 1, maxLength: MAX_NATIVE_TEXT_LENGTH }),
        generatedSpeech: Type.Optional(Type.Boolean()),
        local: Type.Optional(Type.Boolean()),
      },
      { additionalProperties: false },
    ),
    result: Empty,
  },
  /** Stops the speech in progress; resolves the same when nothing is being read. */
  'speech.stop': { params: Empty, result: Empty },
  /** Opens an http(s) link in the default browser; Swift checks the scheme again. */
  'link.open': {
    params: Type.Object(
      { url: Type.String({ maxLength: 8192, pattern: '^https?://' }) },
      { additionalProperties: false },
    ),
    result: Empty,
  },
  ...NativeFileCalls,
  ...NativeTextCalls,
  ...NativeCommandOptionsCalls,
  ...NativeUpdateCalls,
  ...NativeNotificationCalls,
  ...NativeStatusItemCalls,
  ...NativePluginSurfaceCalls,
  ...NativeComputerCalls,
  ...NativeChromeCalls,
  ...NativeComputerPreviewCalls,
  /**
   * Confirms an approval in a native dialog the page cannot forge. Only an identifier crosses:
   * Swift reads what it approves from the service and approves exactly what it showed
   * (`via: 'shell'`). `mcpServer`: a launch approval (`GET /v1/admin/approvals/mcp/:serverId`,
   * approved with its fingerprint). `pluginTrust`: running a plugin's code outside the sandbox
   * (`GET /v1/admin/approvals/plugin-trust/:pluginId`, approved with its `runtimeContentHash`;
   * a 409 `approval_changed` answers `changed`, a plugin that may not be trusted `unavailable`).
   */
  'approval.request': {
    params: Type.Union([
      Type.Object(
        {
          kind: Type.Literal('mcpServer'),
          /** `McpServerIdSchema`: a user server's identifier, or `<plugin>:<server>`. */
          serverId: Type.String({ minLength: 1, maxLength: 193, pattern: MCP_SERVER_ID_PATTERN }),
        },
        { additionalProperties: false },
      ),
      Type.Object(
        {
          kind: Type.Literal('pluginTrust'),
          /** An installed plugin's id (plugin-kit `PLUGIN_NAME_PATTERN`). */
          pluginId: Type.String({ minLength: 1, maxLength: 64, pattern: PLUGIN_ID_PATTERN }),
        },
        { additionalProperties: false },
      ),
    ]),
    result: ApprovalRequestResultSchema,
  },
  ...NativeSelectionToolbarCalls,
  /**
   * Shows the system's Accessibility trust prompt while the app is not trusted, and opens System
   * Settings › Privacy & Security › Accessibility. `accessibility.trust` reports the outcome.
   */
  'accessibility.request': { params: Empty, result: Empty },
  /**
   * Shows the system's Screen Recording prompt while the app may not capture the screen, and opens
   * System Settings › Privacy & Security › Screen & System Audio Recording.
   * `screenRecording.trust` reports the outcome.
   */
  'screenRecording.request': { params: Empty, result: Empty },
  /** Open panel on application bundles, multiple selection; `apps` is empty when cancelled. */
  'apps.pick': {
    params: Empty,
    result: Type.Object(
      {
        apps: Type.Array(
          Type.Object(
            {
              bundleId: Type.String({ minLength: 1, maxLength: 255 }),
              name: Type.String({ minLength: 1, maxLength: 255 }),
            },
            { additionalProperties: false },
          ),
          { maxItems: 20 },
        ),
      },
      { additionalProperties: false },
    ),
  },
  ...NativeShortcutRecordingCalls,
  ...NativeRecordingCalls,
  ...NativeCaptureTextCalls,
  ...NativePanelModalCalls,
  ...NativeDiagnosticsCalls,
  ...NativeVoiceCalls,
} satisfies Record<string, { params: TSchema; result: TSchema }>;
