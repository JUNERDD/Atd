import { Type } from 'typebox';
import { UserAppIdSchema } from './user-app-contract.ts';

/** The widget families a desktop pin draws (agent-contracts `WidgetFamilySchema`). */
const PinFamily = Type.Union([
  Type.Literal('systemSmall'),
  Type.Literal('systemMedium'),
  Type.Literal('systemLarge'),
]);

/** Mirrors agent-contracts `WidgetIdSchema` (this file cannot import the contracts package). */
const PinWidgetId = Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' });

/** What a desktop pin shows: one of the app's declared widgets in one of its declared families. */
export const PinWidgetSchema = Type.Object(
  { widgetId: PinWidgetId, family: PinFamily },
  { additionalProperties: false },
);

/** Where a panel reveal came from, for opt-in usage telemetry (`panel.opened`). */
export const PanelOpenEntrySchema = Type.Union([
  Type.Literal('shortcut'),
  Type.Literal('status_item'),
  Type.Literal('mini_panel'),
  Type.Literal('onboarding'),
  Type.Literal('command'),
  Type.Literal('other'),
]);

/** The most apps the desktop holds pins of; the shell refuses a pin beyond it. */
export const MAX_DESKTOP_PINS = 24;

/**
 * One app's desktop pin as the shell shows it: the declared widget and the family it draws. A
 * null `widgetId` is the app's icon tile, small (icon and name) when `family` is null or
 * `systemSmall`, medium (icon, name and description) when it is `systemMedium`. An app has at
 * most one pin.
 */
export const DesktopPinSchema = Type.Object(
  {
    appId: UserAppIdSchema,
    widgetId: Type.Union([PinWidgetId, Type.Null()]),
    family: Type.Union([PinFamily, Type.Null()]),
  },
  { additionalProperties: false },
);

/** Window focus, panel visibility, and user-app window/pin state pushed by the shell. */
export const NativeWindowEvents = {
  /** The window became or stopped being key; drives the inactive glass dimming. */
  'window.active': Type.Object({ active: Type.Boolean() }, { additionalProperties: false }),
  /** The panel hides at alpha 0 and keeps running, so the page pauses optional work meanwhile. */
  'window.visibility': Type.Object(
    { visible: Type.Boolean(), entry: Type.Optional(PanelOpenEntrySchema) },
    { additionalProperties: false },
  ),
};

/** User-app window and desktop-pin presence events pushed to every renderer page. */
export const NativeUserAppEvents = {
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
};
