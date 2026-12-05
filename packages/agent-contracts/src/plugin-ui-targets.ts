import { ItemNameSchema } from '@atd/plugin-kit/model';
import { Type, type Static } from 'typebox';
import { PluginIdSchema } from './plugins.js';
import { SlotSubjectSchema } from './ui-slots.js';

/**
 * A plugin's own UI the host opens or places (decision C37): one of its host views (L2) or one of
 * its surfaces (L3). A runtime opens one through `ui.open` while a command the user started runs;
 * the service checks it and announces it as `invalidate {scope: 'pluginOpen'}`, and only the panel
 * window acts on that. The user may also pick one to fill the home screen's empty state
 * (`UserSettings.homeEmpty`).
 */

export const PluginOpenTargetSchema = Type.Union([
  Type.Object(
    { kind: Type.Literal('view'), view: ItemNameSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal('surface'), surface: ItemNameSchema },
    { additionalProperties: false },
  ),
]);
export type PluginOpenTarget = Static<typeof PluginOpenTargetSchema>;

/**
 * What the opened UI acts on, as a slot hands it: the item menu's subject and the text (the
 * selection, a turn's answer or the composer text). A view gets it in its `load` event, an overlay
 * surface as its initialize `context`.
 */
export const PluginOpenContextSchema = Type.Object(
  {
    subject: Type.Optional(SlotSubjectSchema),
    text: Type.Optional(Type.String({ maxLength: 100_000 })),
  },
  { additionalProperties: false },
);
export type PluginOpenContext = Static<typeof PluginOpenContextSchema>;

/**
 * What fills the home screen's empty state: a home-declared view or a `homeEmpty` surface of an
 * enabled plugin, or null for the built-in welcome block, which also shows while the chosen one is
 * off or gone.
 */
export const HomeEmptySettingSchema = Type.Union([
  Type.Object(
    { pluginId: PluginIdSchema, kind: Type.Literal('view'), view: ItemNameSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { pluginId: PluginIdSchema, kind: Type.Literal('surface'), surface: ItemNameSchema },
    { additionalProperties: false },
  ),
  Type.Null(),
]);
export type HomeEmptySetting = Static<typeof HomeEmptySettingSchema>;

export const DEFAULT_HOME_EMPTY_SETTING: HomeEmptySetting = null;
