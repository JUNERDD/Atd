import { Type, type Static } from 'typebox';
import { CommandModelSchema, CommandThinkingLevelSchema } from './command-run.js';

/**
 * A plugin's model presets (component kind `preset`) as this host maps them onto its own run
 * settings. A model role names the model alias of the same name (trimmed and ignoring case, the
 * way alias names are unique); a model id names the connected provider connection whose models
 * list it, the default connection first; a preset without a model keeps the app's default. The
 * reasoning level is one of the host's levels, `inherit` when the preset names none. Presets are
 * shown read-only on their plugin's page (`PluginDetail.presets`); no picker offers them yet.
 */

/**
 * Why part of a preset cannot apply as written:
 * - `role`: no model alias has the role's name;
 * - `model`: no connected provider lists the model id;
 * - `thinking`: the value is not a reasoning level this host has.
 */
export const PluginPresetProblemSchema = Type.Object(
  {
    field: Type.Union([Type.Literal('role'), Type.Literal('model'), Type.Literal('thinking')]),
    /** The role, model id or level as the plugin wrote it. */
    value: Type.String({ minLength: 1, maxLength: 256 }),
  },
  { additionalProperties: false },
);
export type PluginPresetProblem = Static<typeof PluginPresetProblemSchema>;

export const PluginPresetSchema = Type.Object(
  {
    /** The item's qualified name, as `PluginItem.name` has it. */
    name: Type.String({ minLength: 1, maxLength: 256 }),
    /** Whether the preset is in effect (its plugin and item are on and reviewed). */
    effective: Type.Boolean(),
    /** The run model the preset maps to; null when the model it names is unavailable. */
    model: Type.Union([CommandModelSchema, Type.Null()]),
    /** The reasoning level it maps to; null when its value is not a level. */
    thinkingLevel: Type.Union([CommandThinkingLevelSchema, Type.Null()]),
    /** Empty when every part applies. */
    problems: Type.Array(PluginPresetProblemSchema, { maxItems: 3 }),
  },
  { additionalProperties: false },
);
export type PluginPreset = Static<typeof PluginPresetSchema>;
