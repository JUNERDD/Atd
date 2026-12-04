import { Type, type Static } from 'typebox';
import { Identifier } from './identifiers.js';

/**
 * Plugin notices: what a plugin asked to tell the person (`notifications.show`). Like task and
 * automation notices, the shell pulls them after a `pluginNotices` invalidation (shell-only
 * routes), decides from its own preferences and permission whether to post a system notification,
 * and acknowledges every notice it read, so each is handled once however many windows are open.
 * The service keeps them in memory only and drops what nobody acknowledged within an hour, or
 * once the plugin is disabled or removed.
 */

/** Pending notices the service keeps; older unacknowledged ones are dropped. */
export const MAX_PLUGIN_NOTICES = 50;
/** Pending notices one plugin may hold, so one plugin cannot crowd out the others'. */
export const MAX_PLUGIN_NOTICES_PER_PLUGIN = 10;

/** The plugin a notice is about, named when the notice was made. */
const pluginFields = {
  id: Identifier,
  /** The plugin that posted it, as its runtime or surface was identified; never its input. */
  pluginId: Type.String({ minLength: 1, maxLength: 128 }),
  /**
   * The plugin's name when the notice was made, which the notification shows as its source so
   * a plugin cannot pass for Atd or another app. User data, never translated.
   */
  pluginName: Type.String({ minLength: 1, maxLength: 120 }),
  createdAt: Type.String(),
};

/** What the plugin asked to say (`notifications.show`). */
export const PluginMessageNoticeSchema = Type.Object(
  {
    kind: Type.Literal('message'),
    ...pluginFields,
    /** Runtime text of the plugin's, shown as it is. */
    title: Type.String({ minLength: 1, maxLength: 256 }),
    /** Runtime text the shell shows only while the person allows message previews. */
    body: Type.Optional(Type.String({ maxLength: 2000 })),
    /**
     * The plugin's replacement key: a newer notice with the same tag replaces the plugin's
     * earlier one, and the shell replaces the notification it showed for it.
     */
    tag: Type.Optional(Identifier),
  },
  { additionalProperties: false },
);
export type PluginMessageNotice = Static<typeof PluginMessageNoticeSchema>;

/**
 * Atd telling the person that a running plugin asked for a permission no window could ask about
 * (design §3: the call was refused at once). The shell words it from its own String Catalog, never
 * from plugin text, and opening it shows the plugin's page, where the pending request is answered.
 * A newer one for the same plugin replaces the earlier one.
 */
export const PluginConsentNoticeSchema = Type.Object(
  {
    kind: Type.Literal('consentNeeded'),
    ...pluginFields,
    /** The pending consent request (`capabilities-consents.ts`) the plugin page answers. */
    requestId: Identifier,
    /** The capability modules the request covers, for the notification's wording. */
    modules: Type.Array(Type.String({ minLength: 1, maxLength: 64 }), {
      minItems: 1,
      maxItems: 16,
    }),
  },
  { additionalProperties: false },
);
export type PluginConsentNotice = Static<typeof PluginConsentNoticeSchema>;

/**
 * Atd telling the person that it paused a plugin's hooks for the rest of a conversation, because
 * they kept answering too late. The shell words it from its own String Catalog, so it follows the
 * app's language. A newer one for the same plugin replaces the earlier one.
 */
export const PluginHooksPausedNoticeSchema = Type.Object(
  { kind: Type.Literal('hooksPaused'), ...pluginFields },
  { additionalProperties: false },
);
export type PluginHooksPausedNotice = Static<typeof PluginHooksPausedNoticeSchema>;

export const PluginNoticeSchema = Type.Union([
  PluginMessageNoticeSchema,
  PluginConsentNoticeSchema,
  PluginHooksPausedNoticeSchema,
]);
export type PluginNotice = Static<typeof PluginNoticeSchema>;

/** GET `/v1/plugin-notices` (shell only): unacknowledged notices, oldest first. */
export const PluginNoticesResponseSchema = Type.Object(
  { notices: Type.Array(PluginNoticeSchema, { maxItems: MAX_PLUGIN_NOTICES }) },
  { additionalProperties: false },
);
export type PluginNoticesResponse = Static<typeof PluginNoticesResponseSchema>;

/** POST `/v1/plugin-notices/ack` (shell only): the notices it read. Unknown ids are ignored. */
export const AckPluginNoticesRequestSchema = Type.Object(
  { ids: Type.Array(Identifier, { minItems: 1, maxItems: MAX_PLUGIN_NOTICES }) },
  { additionalProperties: false },
);
export type AckPluginNoticesRequest = Static<typeof AckPluginNoticesRequestSchema>;
