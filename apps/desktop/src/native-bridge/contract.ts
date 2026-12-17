/**
 * The JS↔Swift bridge between the renderer and the macOS shell: the single source of truth, with
 * its calls in `calls.ts`. JS validates every message Swift delivers against these schemas;
 * `scripts/export-bridge-schema.mjs` exports them as JSON Schema (`native-bridge.schema.json`),
 * from which the Swift Codable types are generated. The export script loads these files with Node's
 * type stripping, so they import nothing but TypeBox and each other (by their `.ts` file names) and
 * use only erasable TypeScript syntax. The page's static types derive from these schemas in
 * `client.ts`.
 *
 * Transport: JS posts `JsMessage` values to `window.webkit.messageHandlers[MESSAGE_HANDLER]`; Swift
 * answers and pushes one `SwiftMessage` per `callAsyncJavaScript(DELIVER_SCRIPT)` call, with the
 * message bound to `DELIVER_ARGUMENT`. The delivery function is synchronous.
 */
import { Type, type TSchema } from 'typebox';
import { NativeAppearanceEvents } from './appearance-events.ts';
import { NativeCalls } from './calls.ts';
import { NativeCaptureEvents } from './capture-calls.ts';
import { NativeCaptureTextEvents } from './capture-text-calls.ts';
import {
  CommandArgumentsSchema,
  NativeCommandOptionsEvents,
  ShortcutCommandIntentSchema,
} from './command-options.ts';
import { NativeComputerEvents } from './computer-calls.ts';
import { NativeDiagnosticsEvents } from './diagnostics-calls.ts';
import { ImportFailureSchema, NativeFileRefSchema, NativeFolderRefSchema } from './file-calls.ts';
import { NativeNotificationPosts } from './notification-calls.ts';
import { NativePanelModalEvents } from './panel-modal-calls.ts';
import { NativePluginSurfaceEvents } from './plugin-surface-calls.ts';
import { Empty, Text } from './primitives.ts';
import { NativePreferencePosts } from './preference-posts.ts';
import { NativeRecordingEvents } from './recording-calls.ts';
import { NativeSettingsEvents } from './settings-events.ts';
import { NativeShortcutRecordingEvents } from './shortcut-recording.ts';
import { NativeTaskEvents } from './task-events.ts';
import { NativeTextEvents, NativeTextPosts, NativeWriteTargetSchema } from './text-calls.ts';
import { NativeUpdateEvents, NativeUpdatePosts } from './update-calls.ts';
import { NativeVoiceEvents, NativeVoicePosts } from './voice-calls.ts';
import { UserAppIdSchema } from './user-app-contract.ts';
import {
  DesktopPinSchema,
  DragRectSchema,
  GuideRectSchema,
  MAX_DESKTOP_PINS,
  MiniPanelOpenOnSchema,
  PinWidgetSchema,
} from './window-calls.ts';

/** `WKScriptMessageHandler` name the page posts to. */
export const MESSAGE_HANDLER = 'aiNative';
/** The function body Swift runs with `callAsyncJavaScript`, binding `DELIVER_ARGUMENT`. */
export const DELIVER_SCRIPT = 'window.aiNative.deliver(message)';
export const DELIVER_ARGUMENT = 'message';

/** Longest text `onboarding.selection` takes; the practice area's sample is far shorter. */
export const MAX_PRACTICE_SELECTION_LENGTH = 2000;

/** Posts: JS → Swift one-way messages; Swift sends no reply. */
export const NativePosts = {
  /** The page installed its delivery function; Swift flushes what it queued until now. */
  'bridge.ready': Empty,
  ...NativePreferencePosts,
  ...NativeTextPosts,
  /**
   * The window drag regions in CSS pixels from the web view's top-left, interactive children
   * already cut out, and whether a window chrome drag area has mounted with non-zero bounds
   * (even when a full-window modal portal temporarily cuts `rects` down to `[]`). Sent on every
   * layout change; `[]` (`chrome: false`) on teardown.
   */
  'window.dragRegions': Type.Object(
    {
      rects: Type.Array(DragRectSchema, { maxItems: 64 }),
      chrome: Type.Optional(Type.Boolean()),
    },
    { additionalProperties: false },
  ),
  /**
   * The welcome guide's glass surface in CSS pixels from the web view's top-left, and its corner
   * radius; the shell lays the window material (the panel's and Settings' glass) under it. The
   * opening page sends its whole box (radius 0); the card takes the glass over by sending its own
   * once its entrance is at rest, then on every resize, and `null` once the guide starts closing
   * and on teardown. `fade` is how many seconds the glass takes to fade in when the post shows
   * hidden glass, or out when it is `null` (eased in and out); shown glass moves at once. The
   * shell takes it only from the guide's own web view.
   */
  'onboarding.surface': Type.Object(
    {
      rect: Type.Union([GuideRectSchema, Type.Null()]),
      radius: Type.Number({ minimum: 0 }),
      fade: Type.Number({ minimum: 0 }),
    },
    { additionalProperties: false },
  ),
  /**
   * The welcome guide's practice selection: the bounding box of text selected in its practice
   * area, in CSS pixels from the web view's top-left, and that text. The shell shows the real
   * selection toolbar beside it (while the toolbar is on and the app is trusted for
   * Accessibility), and its Ask Atd and commands take this text as the selection. `null` hides
   * that toolbar: sent when the selection collapses or leaves the practice text, on a key, a
   * scroll or a step change, once the guide starts closing and on teardown. The shell takes it
   * only from the guide's own web view.
   */
  'onboarding.selection': Type.Object(
    {
      rect: Type.Union([GuideRectSchema, Type.Null()]),
      text: Text(MAX_PRACTICE_SELECTION_LENGTH),
    },
    { additionalProperties: false },
  ),
  /** Opens a virtual socket: Swift connects one real socket to the service for it. */
  'socket.open': Type.Object(
    { socketId: Type.String({ minLength: 1, maxLength: 64 }), path: Type.Literal('/v1/stream') },
    { additionalProperties: false },
  ),
  'socket.send': Type.Object(
    { socketId: Type.String({ minLength: 1, maxLength: 64 }), data: Type.String() },
    { additionalProperties: false },
  ),
  ...NativeUpdatePosts,
  ...NativeNotificationPosts,
  ...NativeVoicePosts,
  'socket.close': Type.Object(
    {
      socketId: Type.String({ minLength: 1, maxLength: 64 }),
      code: Type.Integer({ minimum: 1000, maximum: 4999 }),
      reason: Text(123),
    },
    { additionalProperties: false },
  ),
  /**
   * Drags the app's pin out of the page: posted once a press on the app's card, or on one of its
   * widget previews, moved past the drag threshold, with the button still down. The shell starts
   * a native drag from that press with the pin as its image; a drop on the desktop pins the app
   * there or moves its pin, and Escape or a drop anywhere else ends it without a change. `widget`
   * is what the pin shows, as for `userApp.pin` (an undeclared one ends the drag before it
   * starts); null keeps what a pinned app shows and gives a new pin the app's default. The shell
   * takes it only from the panel and the settings window, while the left button is down after a
   * press under two seconds old.
   */
  'userApp.pinDrag': Type.Object(
    { appId: UserAppIdSchema, widget: Type.Union([PinWidgetSchema, Type.Null()]) },
    { additionalProperties: false },
  ),
} satisfies Record<string, TSchema>;

/** One socket frame; Swift batches them per run-loop turn, in order. */
export const SocketFrameSchema = Type.Union([
  Type.Object(
    { socketId: Type.String(), kind: Type.Literal('open') },
    { additionalProperties: false },
  ),
  Type.Object(
    { socketId: Type.String(), kind: Type.Literal('message'), data: Type.String() },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      socketId: Type.String(),
      kind: Type.Literal('close'),
      /** The peer's or the relay's close frame unchanged (1012: the service restarted). */
      code: Type.Integer({ minimum: 1000, maximum: 4999 }),
      reason: Type.String(),
    },
    { additionalProperties: false },
  ),
]);

/** Events: Swift → JS pushes. */
export const NativeEvents = {
  /** The window became or stopped being key; drives the inactive glass dimming. */
  'window.active': Type.Object({ active: Type.Boolean() }, { additionalProperties: false }),
  /** The panel hides at alpha 0 and keeps running, so the page pauses optional work meanwhile. */
  'window.visibility': Type.Object({ visible: Type.Boolean() }, { additionalProperties: false }),
  ...NativeAppearanceEvents,
  /**
   * A command shortcut or selection toolbar command fired; Swift already captured the selection.
   * `id`: the registration id of a command shortcut (`CommandShortcut.id`), which the page maps to
   * its command and launches with that shortcut's settings, or a command id (the selection
   * toolbar and the mini panel), which launches the command with its own.
   * `target`: the text field focused in the app the command ran from (absent when none was found,
   * Accessibility is off, or the panel had the focus), which `text.write` can write the answer into.
   * `arguments`: values picked in the shell's options, over the remembered ones; `intent`: what to
   * do with the command (`ShortcutCommandIntentSchema`, absent: `run`).
   */
  'shortcut.command': Type.Object(
    {
      id: Type.String({ minLength: 1, maxLength: 128 }),
      target: Type.Optional(NativeWriteTargetSchema),
      arguments: Type.Optional(CommandArgumentsSchema),
      intent: Type.Optional(ShortcutCommandIntentSchema),
    },
    { additionalProperties: false },
  ),
  ...NativeCaptureEvents,
  /**
   * Swift imported the files of one gesture (a drop, a paste, the Finder service) through
   * `/v1/resources/import` and registered its folders through `/v1/folders/register`. Every item
   * lands in exactly one list: a failed request's items and those past the gesture's limits are
   * `failed` and `tooMany` failures, so `failures` has no fixed bound.
   */
  'resources.imported': Type.Object(
    {
      resources: Type.Array(NativeFileRefSchema, { maxItems: 10 }),
      folders: Type.Array(NativeFolderRefSchema, { maxItems: 10 }),
      failures: Type.Array(ImportFailureSchema),
    },
    { additionalProperties: false },
  ),
  /**
   * The panel's file drop, a state the shell replays: `over` while files are dragged over the
   * panel, `importing` from a drop until its import answered, `none` otherwise. `files` counts the
   * dragged items (folders, promised files and a bitmap included); `attachable` those the drop's
   * import would take: its first 10 files, of any format, and its first 10 folders. The shell
   * reports only a drag that carries one, so `attachable` is at least 1 during `over`; the service
   * may still refuse a file after the drop. Both are 0 outside `over`.
   */
  'files.drag': Type.Object(
    {
      phase: Type.Union([Type.Literal('over'), Type.Literal('importing'), Type.Literal('none')]),
      files: Type.Integer({ minimum: 0 }),
      attachable: Type.Integer({ minimum: 0, maximum: 20 }),
    },
    { additionalProperties: false },
  ),
  /** Edit → Undo/Redo from the shell's menu, sent in place of `undo:`/`redo:` (`edit-commands.ts`). */
  'edit.command': Type.Object(
    { command: Type.Union([Type.Literal('undo'), Type.Literal('redo')]) },
    { additionalProperties: false },
  ),
  /**
   * Whether the shell is reading text aloud (`speech.speak`), sent to every page on each change
   * and replayed when a page becomes ready. It turns false when the speech ends, is stopped or
   * fails; a `speech.speak` that replaces another keeps it true.
   */
  'speech.state': Type.Object({ speaking: Type.Boolean() }, { additionalProperties: false }),
  /**
   * The selection toolbar's Ask Atd fired; Swift already captured the selection and showed the
   * panel. The page takes it (`capture`), inserts it as a quote and focuses the composer.
   */
  'selection.ask': Empty,
  /**
   * The mini panel's New task: Swift already showed the panel. The page leaves the open task for a
   * new task's composer, as the panel's own New task button does.
   */
  'task.new': Empty,
  /**
   * Whether the mini panel shows on the screen edge (`miniPanel.setShown`, the menu bar's toggle
   * and the mini panel's own Hide) and how it opens (`miniPanel.setOpenOn` and its context menu),
   * sent to every page on each change and replayed when a page becomes ready.
   */
  'miniPanel.state': Type.Object(
    { shown: Type.Boolean(), openOn: MiniPanelOpenOnSchema },
    { additionalProperties: false },
  ),
  /**
   * Whether the app is trusted for Accessibility (selection capture and the selection toolbar
   * need it), sent to every page on each change and replayed when a page becomes ready.
   */
  'accessibility.trust': Type.Object({ trusted: Type.Boolean() }, { additionalProperties: false }),
  /**
   * Whether this running app may capture the screen (screenshots need Screen Recording), sent to
   * every page on each change and replayed when a page becomes ready. macOS applies a new grant
   * only to a relaunched app, so `trusted` can stay false after the user allows it.
   */
  'screenRecording.trust': Type.Object(
    { trusted: Type.Boolean() },
    { additionalProperties: false },
  ),
  ...NativeUpdateEvents,
  ...NativeComputerEvents,
  ...NativeShortcutRecordingEvents,
  'socket.frames': Type.Object(
    { frames: Type.Array(SocketFrameSchema, { minItems: 1 }) },
    { additionalProperties: false },
  ),
  /**
   * A user app window opened, reloaded or closed: `version` is the version it loaded, null once
   * closed. Sent to every page on each change and replayed for each open window when a page
   * becomes ready, so the renderer knows which open apps to reload after an `apps` invalidate.
   */
  'userApp.state': Type.Object(
    {
      appId: UserAppIdSchema,
      open: Type.Boolean(),
      version: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
    },
    { additionalProperties: false },
  ),
  /**
   * The apps pinned to the desktop and what each pin shows, oldest pin first: the whole list, sent
   * to every page on each change and replayed when a page becomes ready, including a settings
   * window opened later.
   */
  'userApp.pins': Type.Object(
    { pins: Type.Array(DesktopPinSchema, { maxItems: MAX_DESKTOP_PINS }) },
    { additionalProperties: false },
  ),
  ...NativeTaskEvents,
  ...NativeSettingsEvents,
  ...NativePluginSurfaceEvents,
  ...NativeTextEvents,
  ...NativeCommandOptionsEvents,
  ...NativeRecordingEvents,
  ...NativeCaptureTextEvents,
  ...NativePanelModalEvents,
  ...NativeDiagnosticsEvents,
  ...NativeVoiceEvents,
} satisfies Record<string, TSchema>;

const CallId = Type.Integer({ minimum: 1 });

/** Everything JS posts: a call (answered by id) or a one-way post. */
export const JsMessageSchema = Type.Union([
  ...Object.entries(NativeCalls).map(([method, { params }]) =>
    Type.Object(
      { type: Type.Literal('call'), id: CallId, method: Type.Literal(method), params },
      { additionalProperties: false },
    ),
  ),
  ...Object.entries(NativePosts).map(([method, params]) =>
    Type.Object(
      { type: Type.Literal('post'), method: Type.Literal(method), params },
      { additionalProperties: false },
    ),
  ),
]);

/**
 * Everything Swift delivers. A `result` value is checked against its call's `result` schema once
 * JS matched the id; events are checked whole.
 */
export const SwiftMessageSchema = Type.Union([
  Type.Object(
    { type: Type.Literal('result'), id: CallId, value: Type.Unknown() },
    { additionalProperties: false },
  ),
  Type.Object(
    { type: Type.Literal('error'), id: CallId, message: Type.String({ maxLength: 2000 }) },
    { additionalProperties: false },
  ),
  ...Object.entries(NativeEvents).map(([event, payload]) =>
    Type.Object(
      { type: Type.Literal('event'), event: Type.Literal(event), payload },
      { additionalProperties: false },
    ),
  ),
]);
