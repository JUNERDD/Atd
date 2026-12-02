import { Type, type Static } from 'typebox';

/**
 * Plugin status items: the menu bar item each plugin may keep (`status.set`). The service holds
 * the state; the renderer reads it after a `statusItems` invalidation and hands it to the shell,
 * which draws the items (plugin-system plan T5.8).
 */

/**
 * One plugin's menu bar status item as it last set it (`status.set`): short text, an SF Symbol
 * name the shell checks before showing it, or both, and the plugin's own command a click runs.
 * The service keeps one per enabled plugin and drops it when the plugin is disabled or removed.
 */
export const StatusItemSchema = Type.Object(
  {
    pluginId: Type.String({ minLength: 1, maxLength: 128 }),
    text: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    symbol: Type.Optional(Type.String({ minLength: 1, maxLength: 128, pattern: '^[a-z0-9.]+$' })),
    /** An item name of the plugin's commands (plugin-kit `ITEM_NAME_PATTERN`), unqualified. */
    command: Type.Optional(
      Type.String({ minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' }),
    ),
    updatedAt: Type.String(),
  },
  { additionalProperties: false },
);
export type StatusItem = Static<typeof StatusItemSchema>;

/**
 * GET `/v1/status-items`: every enabled plugin's status item, by plugin id; a `statusItems`
 * invalidation tells clients to read it again.
 */
export const StatusItemsResponseSchema = Type.Object(
  { items: Type.Array(StatusItemSchema) },
  { additionalProperties: false },
);
export type StatusItemsResponse = Static<typeof StatusItemsResponseSchema>;
