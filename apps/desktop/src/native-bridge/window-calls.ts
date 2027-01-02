/**
 * The native bridge's window and app presence calls (`NativeWindowCalls`, part of `NativeCalls` in
 * `calls.ts`): showing and pinning the panel, the shell's app preferences, the mini panel on the
 * screen edge, opening the settings, welcome guide, user app and generative view windows, and
 * pinning user apps to the desktop. Loaded by the export
 * script with Node's type stripping, so it imports nothing but TypeBox and its sibling contract
 * files (by their `.ts` names) and uses only erasable TypeScript syntax.
 */
import { Type, type TSchema } from 'typebox';
import { Empty } from './primitives.ts';
import { UserAppIdSchema } from './user-app-contract.ts';
import { PanelOpenEntrySchema, PinWidgetSchema } from './window-events.ts';

/** A window drag region rectangle in CSS pixels from the web view's top-left. */
export const DragRectSchema = Type.Object(
  { x: Type.Number(), y: Type.Number(), width: Type.Number(), height: Type.Number() },
  { additionalProperties: false },
);

/** A rectangle the welcome guide reports, in CSS pixels from the web view's top-left. */
export const GuideRectSchema = Type.Object(
  {
    x: Type.Number({ minimum: 0 }),
    y: Type.Number({ minimum: 0 }),
    width: Type.Number({ minimum: 0 }),
    height: Type.Number({ minimum: 0 }),
  },
  { additionalProperties: false },
);

// CSS pixels from the top left. The invisible strips above and below a rounded row belong
// to its pointer target only. The default sRGB wash can be overridden per control.
const colorChannel = Type.Integer({ minimum: 0, maximum: 255 });
const fraction = Type.Number({ minimum: 0, maximum: 1 });
const control = { ...GuideRectSchema.properties, radius: Type.Number({ minimum: 0 }) };
const hoverTint = Type.Object(
  {
    red: colorChannel,
    green: colorChannel,
    blue: colorChannel,
    alpha: fraction,
  },
  { additionalProperties: false },
);
// A scrolling row reports only its visible hit box. Preserve its original
// corners, the viewport fade and any floating controls in front of it.
const hoverMask = Type.Object(
  {
    cropTop: Type.Number({ minimum: 0 }),
    cropBottom: Type.Number({ minimum: 0 }),
    stops: Type.Array(
      Type.Object({ at: fraction, alpha: fraction }, { additionalProperties: false }),
      { minItems: 2, maxItems: 16 },
    ),
    cutouts: Type.Array(Type.Object(control, { additionalProperties: false }), { maxItems: 8 }),
  },
  { additionalProperties: false },
);
const menuRow = Type.Object(
  {
    ...control,
    above: Type.Number({ minimum: 0 }),
    below: Type.Number({ minimum: 0 }),
    tint: Type.Optional(hoverTint),
    mask: Type.Optional(hoverMask),
    // The selected clipboard record keeps its tint even after the pointer leaves.
    selected: Type.Optional(Type.Boolean()),
    // Keep a visible selection painted while a menu owns input and the cursor.
    passive: Type.Optional(Type.Boolean()),
    // Keep an open trigger's wash in the same native layer tree when the pointer enters its menu.
    expanded: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export const MAX_MENU_HOVER_ROWS = 64;
const menuHover = Type.Object(
  {
    rows: Type.Array(menuRow, { minItems: 1, maxItems: MAX_MENU_HOVER_ROWS }),
    ...hoverTint.properties,
  },
  { additionalProperties: false },
);
/** A null menu restores WebKit painting on layout changes or dismissal. */
export const MenuHoverPostSchema = Type.Object(
  { menu: Type.Union([menuHover, Type.Null()]) },
  { additionalProperties: false },
);

/** The service's task identifier, as the view origin accepts it (`ViewOrigin` in the shell). */
const ViewTaskId = Type.String({ pattern: '^[a-zA-Z0-9_-]{1,128}$' });

/**
 * How the mini panel opens from its pill: `hover` as the pointer reaches it, or `click` only on a
 * click (the default), the pointer only swelling the pill.
 */
export const MiniPanelOpenOnSchema = Type.Union([Type.Literal('hover'), Type.Literal('click')]);

/**
 * Where a summon shows the task panel, always on the display under the cursor: docked in the
 * bottom-right corner of its work area (the default), centered in it, or where the user last moved
 * the panel on that display (centered until they have).
 */
export const PanelPlacementSchema = Type.Union([
  Type.Literal('bottomRight'),
  Type.Literal('center'),
  Type.Literal('lastPosition'),
]);

export const NativeWindowCalls = {
  /**
   * The panel reports the first service settings before the shell reveals a launch window.
   * `onboarding` opens the guide, `ready` reveals a normally launched panel, and `unavailable`
   * reveals its connection state without consuming the decision if the service recovers.
   * Only the panel may call this. Repeated resolved states never reopen a launch window.
   */
  'app.startup': {
    params: Type.Object(
      {
        state: Type.Union([
          Type.Literal('onboarding'),
          Type.Literal('ready'),
          Type.Literal('unavailable'),
        ]),
      },
      { additionalProperties: false },
    ),
    result: Type.Object({ onboardingShown: Type.Boolean() }, { additionalProperties: false }),
  },
  /** Shows and focuses the panel, optionally tagging the entry point for `panel.opened` telemetry. */
  'window.show': {
    params: Type.Object(
      { entry: Type.Optional(PanelOpenEntrySchema) },
      { additionalProperties: false },
    ),
    result: Empty,
  },
  /** Hides the panel (alpha 0; it stays ordered in). */
  'window.hide': { params: Empty, result: Empty },
  'window.setPinned': {
    params: Type.Object({ pinned: Type.Boolean() }, { additionalProperties: false }),
    result: Type.Object({ pinned: Type.Boolean() }, { additionalProperties: false }),
  },
  /**
   * Sets where summons show the panel (`PanelPlacementSchema`) and resolves to the applied value;
   * the shell keeps it. A visible panel stays where it is until the next summon.
   */
  'window.setPlacement': {
    params: Type.Object({ placement: PanelPlacementSchema }, { additionalProperties: false }),
    result: Type.Object({ placement: PanelPlacementSchema }, { additionalProperties: false }),
  },
  /**
   * Window and app preferences the shell owns; `openAtLogin` is null where unsupported.
   * `widgetsAvailable` is false when the app runs outside `/Applications` and `~/Applications`,
   * where macOS does not index the widget extension's App Intents metadata, so its widgets cannot
   * be configured (T1b).
   */
  'app.state': {
    params: Empty,
    result: Type.Object(
      {
        pinned: Type.Boolean(),
        showInDock: Type.Boolean(),
        openAtLogin: Type.Union([Type.Boolean(), Type.Null()]),
        widgetsAvailable: Type.Boolean(),
        panelPlacement: PanelPlacementSchema,
      },
      { additionalProperties: false },
    ),
  },
  'app.setShowInDock': {
    params: Type.Object({ show: Type.Boolean() }, { additionalProperties: false }),
    result: Type.Object({ show: Type.Boolean() }, { additionalProperties: false }),
  },
  /** Resolves to the applied state, false while macOS waits for approval in System Settings. */
  'app.setOpenAtLogin': {
    params: Type.Object({ open: Type.Boolean() }, { additionalProperties: false }),
    result: Type.Object({ open: Type.Boolean() }, { additionalProperties: false }),
  },
  /**
   * Shows or hides the mini panel on the screen edge and resolves to the applied state; the shell
   * keeps it. `miniPanel.state` reports every change to every page, the menu bar's and the mini
   * panel's own toggles included.
   */
  'miniPanel.setShown': {
    params: Type.Object({ shown: Type.Boolean() }, { additionalProperties: false }),
    result: Type.Object({ shown: Type.Boolean() }, { additionalProperties: false }),
  },
  /**
   * Sets how the mini panel opens from its pill (`MiniPanelOpenOnSchema`) and resolves to the
   * applied value; the shell keeps it, and `miniPanel.state` reports every change to every page,
   * the mini panel's own context menu included.
   */
  'miniPanel.setOpenOn': {
    params: Type.Object({ openOn: MiniPanelOpenOnSchema }, { additionalProperties: false }),
    result: Type.Object({ openOn: MiniPanelOpenOnSchema }, { additionalProperties: false }),
  },
  /**
   * The commands the mini panel lists: the enabled commands, in command-list order. The panel
   * pushes them whenever they change; a click on one runs it like its shortcut (`shortcut.command`),
   * so only the id and the name its row shows cross.
   */
  'miniPanel.setCommands': {
    params: Type.Object(
      {
        commands: Type.Array(
          Type.Object(
            {
              id: Type.String({ minLength: 1, maxLength: 128 }),
              name: Type.String({ minLength: 1, maxLength: 256 }),
            },
            { additionalProperties: false },
          ),
          { maxItems: 64 },
        ),
      },
      { additionalProperties: false },
    ),
    result: Empty,
  },
  /**
   * Shows the settings window. A first load opens `commandId`'s editor when it is set, else
   * `section` (a settings section id) when that is set; an open window only comes forward, and the
   * page that asked tells it where to go over the window channel.
   */
  'settings.open': {
    params: Type.Object(
      {
        commandId: Type.Union([Type.String({ maxLength: 128 }), Type.Null()]),
        section: Type.Union([Type.String({ minLength: 1, maxLength: 32 }), Type.Null()]),
      },
      { additionalProperties: false },
    ),
    result: Empty,
  },
  'settings.close': { params: Empty, result: Empty },
  /**
   * Shows the welcome guide: a borderless, transparent window covering the display under the
   * cursor, above the menu bar and the Dock while its full-screen intro plays (activating the app,
   * reusing an open guide), and moves an unpinned panel out of its way. The guide asks for
   * Accessibility in context, so opening it also retires the first-launch Accessibility prompt.
   */
  'onboarding.open': { params: Empty, result: Empty },
  /**
   * The intro ended and the guide's card is in place: the window drops to the normal level, so the
   * panel, the settings window and other apps' windows the guide sends people to show above it.
   */
  'onboarding.settle': { params: Empty, result: Empty },
  /** Closes the welcome guide; `summon` then shows the panel, as its last step's primary action. */
  'onboarding.close': {
    params: Type.Object({ summon: Type.Boolean() }, { additionalProperties: false }),
    result: Empty,
  },
  /**
   * Opens the user app's window, or brings an open one forward; an open window whose loaded
   * version is no longer the app's current one reloads (the shell rereads the app's runtime from
   * the service). Rejects when the service has no such app.
   */
  'userApp.open': {
    params: Type.Object({ appId: UserAppIdSchema }, { additionalProperties: false }),
    result: Empty,
  },
  /** Closes the user app's window; a no-op when it is not open. */
  'userApp.close': {
    params: Type.Object({ appId: UserAppIdSchema }, { additionalProperties: false }),
    result: Empty,
  },
  /**
   * Renders the app widget's latest synced snapshot for one family with the same SwiftUI renderer
   * the widget extension uses, so the renderer can preview widgets without the system gallery.
   * Rejects when the shell has no snapshot for that widget and family.
   */
  'userApp.widgetPreview': {
    params: Type.Object(
      {
        appId: UserAppIdSchema,
        widgetId: Type.String({ minLength: 1, maxLength: 64 }),
        family: Type.Union([
          Type.Literal('systemSmall'),
          Type.Literal('systemMedium'),
          Type.Literal('systemLarge'),
        ]),
      },
      { additionalProperties: false },
    ),
    result: Type.Object({ pngBase64: Type.String() }, { additionalProperties: false }),
  },
  /**
   * Erases the app's web storage (its `WKWebsiteDataStore`): closes its window, releases the web
   * view, then removes the store, retrying while WebKit reports it in use. With `forget`, the app
   * is being deleted, so the shell also drops its content rule list and remembered window frame,
   * and removes its desktop pin. Pairs with the service's data reset
   * (`POST /v1/apps/:appId/clear-data`) or app deletion.
   */
  'userApp.clearData': {
    params: Type.Object(
      { appId: UserAppIdSchema, forget: Type.Boolean() },
      { additionalProperties: false },
    ),
    result: Empty,
  },
  /**
   * Pins the app to the desktop, in the first free place on the display of the window that asked,
   * or changes what its pin shows. `widget` names one of the app's declared widgets and one of its
   * families; null keeps what a pinned app shows, and gives a new pin the app's first widget in its
   * smallest family, or the app's tile when it declares none. Rejects when the app does not exist,
   * the widget or family is not declared, or `MAX_DESKTOP_PINS` apps are pinned already. The new
   * list arrives as `userApp.pins`.
   */
  'userApp.pin': {
    params: Type.Object(
      {
        appId: UserAppIdSchema,
        widget: Type.Union([PinWidgetSchema, Type.Null()]),
      },
      { additionalProperties: false },
    ),
    result: Empty,
  },
  /** Removes the app's desktop pin; a no-op when it has none. */
  'userApp.unpin': {
    params: Type.Object({ appId: UserAppIdSchema }, { additionalProperties: false }),
    result: Empty,
  },
  /**
   * Opens the window of a generative view (agent-contracts `views.ts`), or brings its open window
   * forward: a titled window on the computer-use monitor's glass and fill whose renderer page
   * (`#view?task=…&call=…`) frames the view's window document. `title` names the window; `width`
   * and `height` are the view's preferred size in points, title bar included (`show_ui` `window`,
   * bounded like `VIEW_WINDOW_*`), null for the default size; the shell keeps the window inside
   * the work area. Rejects ids the view origin refuses (`ViewOrigin` in the shell).
   */
  'view.open': {
    params: Type.Object(
      {
        taskId: ViewTaskId,
        callId: Type.String({ minLength: 1, maxLength: 256 }),
        title: Type.String({ minLength: 1, maxLength: 120 }),
        width: Type.Union([Type.Integer({ minimum: 320, maximum: 1600 }), Type.Null()]),
        height: Type.Union([Type.Integer({ minimum: 240, maximum: 1200 }), Type.Null()]),
      },
      { additionalProperties: false },
    ),
    result: Empty,
  },
} satisfies Record<string, { params: TSchema; result: TSchema }>;
