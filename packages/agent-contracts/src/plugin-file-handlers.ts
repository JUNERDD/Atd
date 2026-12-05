import { Type, type Static } from 'typebox';
import { Identifier } from './identifiers.js';
import { PluginIdSchema } from './plugins.js';

/**
 * A plugin trigger that takes opened files (`fileOpen`, decisions.md U5): the composer offers
 * "Send to <plugin>" on a file attachment whose type matches, and sends it only when the user
 * picks it. `mimeTypes` are the trigger's declared types as the service mapped them (exact, or
 * `type/*`); a declared type the service cannot map is left out and reported as a diagnostic.
 */
export const PluginFileHandlerSchema = Type.Object(
  {
    pluginId: PluginIdSchema,
    pluginName: Type.String({ maxLength: 256 }),
    trigger: Type.String({ minLength: 1, maxLength: 128 }),
    mimeTypes: Type.Array(Type.String({ minLength: 1, maxLength: 100 }), { maxItems: 64 }),
  },
  { additionalProperties: false },
);
export type PluginFileHandler = Static<typeof PluginFileHandlerSchema>;

/** `GET /v1/plugin-file-handlers`: the effective file triggers of enabled plugins. */
export const PluginFileHandlerListSchema = Type.Object(
  { handlers: Type.Array(PluginFileHandlerSchema) },
  { additionalProperties: false },
);
export type PluginFileHandlerList = Static<typeof PluginFileHandlerListSchema>;

/**
 * `POST /v1/plugins/:id/triggers/:trigger/files`: hands these shared attachments to the trigger.
 * The service checks each one against the trigger's types and lets the plugin read exactly these.
 */
export const PluginFileHandoffRequestSchema = Type.Object(
  { resourceIds: Type.Array(Identifier, { minItems: 1, maxItems: 10 }) },
  { additionalProperties: false },
);
export type PluginFileHandoffRequest = Static<typeof PluginFileHandoffRequestSchema>;

/**
 * The hand-off's success answer: the trigger accepted the files. A failure is the usual error
 * envelope with a plugin-runtime code (`runtime_blocked`, `trust_required`, `runtime_failed`,
 * `runtime_unavailable`, `runtime_timeout`, `plugin_error`), or 400/409 for a resource the trigger
 * does not take.
 */
export const PluginFileHandoffResponseSchema = Type.Object(
  { ok: Type.Literal(true) },
  { additionalProperties: false },
);
export type PluginFileHandoffResponse = Static<typeof PluginFileHandoffResponseSchema>;
