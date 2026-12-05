/**
 * Plugin menu bar status items across the native bridge (`contract.ts`, plugin-system plan T5.8).
 * The service holds each enabled plugin's item (`GET /v1/status-items`); the panel's page joins it
 * with plugin names and pushes the whole list, and the shell draws one item per entry. Like the
 * rest of the contract, the export script loads this file with Node's type stripping, so it
 * imports nothing but TypeBox and its sibling contract files (by their `.ts` names) and uses only
 * erasable TypeScript syntax.
 */
import { Type } from 'typebox';
import { Empty } from './primitives.ts';

/** A plugin id (plugin-kit `PLUGIN_ID_PATTERN`). */
const PLUGIN_ID_PATTERN = '^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$';

/**
 * One plugin's menu bar item. `symbol` is an SF Symbol name the shell drops when the system has
 * no such symbol; with neither a usable symbol nor `title` the item shows the plugin's initial.
 * `label` (the plugin's name) is the item's accessible name and tooltip. A click runs `commandId`
 * as a mini panel row runs its command (`shortcut.command`), or opens the plugin's settings page
 * (`settings.openPlugin`) when it is null.
 */
export const NativeStatusItemSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 64, pattern: PLUGIN_ID_PATTERN }),
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    symbol: Type.Optional(Type.String({ minLength: 1, maxLength: 128, pattern: '^[a-z0-9.]+$' })),
    label: Type.String({ minLength: 1, maxLength: 256 }),
    commandId: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
  },
  { additionalProperties: false },
);

export const NativeStatusItemCalls = {
  /**
   * Every plugin status item, in the order the menu bar shows them. The panel pushes the whole
   * list when it loads and after each `statusItems` invalidation; an item missing from a push is
   * removed, and an empty list removes them all.
   */
  'statusItems.set': {
    params: Type.Object(
      { items: Type.Array(NativeStatusItemSchema, { maxItems: 32 }) },
      { additionalProperties: false },
    ),
    result: Empty,
  },
};
