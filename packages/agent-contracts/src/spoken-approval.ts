import { Type } from 'typebox';
import { CommandArgumentValuesSchema } from './command-shortcuts.js';
import { SpokenCommandStepSchema, SpokenPluginSchema } from './spoken-turn.js';

/** The existing approval store carries exact, copyable JSON in detail. These closed
 * records let both readers label its fields without dropping unfamiliar information. */
const step = {
  step: Type.Integer({ minimum: 1, maximum: 8 }),
  command: SpokenCommandStepSchema.properties.name,
  plugin: SpokenPluginSchema.properties.pluginId,
  revision: SpokenPluginSchema.properties.revision,
  text: Type.String(),
};
export const PluginCommandApprovalSchema = Type.Object(
  {
    ...step,
    dispatch: Type.Enum(['runtime', 'view', 'surface']),
    destination: SpokenPluginSchema.properties.destination,
    forwardsTo: SpokenPluginSchema.properties.forwardsTo,
    arguments: CommandArgumentValuesSchema,
  },
  { additionalProperties: false },
);
export const PluginTransferApprovalSchema = Type.Object(
  {
    ...step,
    // After up to eight commands the original task agent can receive the final text.
    step: Type.Integer({ minimum: 1, maximum: 9 }),
    source: SpokenCommandStepSchema.properties.name,
    provider: Type.String(),
    model: Type.String(),
    host: Type.Optional(Type.String()),
    files: Type.Array(Type.String()),
  },
  { additionalProperties: false },
);
