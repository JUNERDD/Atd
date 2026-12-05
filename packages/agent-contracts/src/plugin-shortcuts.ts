import { Type, type Static } from 'typebox';
import { Identifier } from './identifiers.js';

/**
 * Shortcuts that installed plugins suggest for their commands (`suggestedShortcut`). A suggestion
 * registers nothing until the person accepts it where the command's shortcuts are managed; an
 * accepted suggestion becomes the command's one shortcut (listed in its `shortcuts` by
 * `/v1/commands`, so the shell registers it like any other), and a declined one is remembered so
 * it is not offered again until the plugin suggests other keys. Turning the plugin off or removing
 * it gives the keys back. Only commands that run today (prompt handlers) are listed.
 *
 * Routes:
 * - `GET  /v1/plugin-shortcuts`              → PluginShortcutListResponse
 * - `POST /v1/plugin-shortcuts/:commandId`   PluginShortcutDecisionRequest → PluginShortcutListResponse
 *
 * Accepting runs the same checks a command save does: keys this platform cannot register are a
 * 400, and keys an application action, the selection toolbar's double-tap or another command's
 * shortcut already holds are a 409. Declining an accepted suggestion removes its shortcut. Every
 * decision announces a command-list change.
 */

/**
 * - `offered`: the plugin suggests keys the person has not decided on.
 * - `accepted`: the keys are the command's shortcut (`accepted` names them).
 * - `declined`: the person turned these keys down.
 */
export const PluginShortcutStateSchema = Type.Union([
  Type.Literal('offered'),
  Type.Literal('accepted'),
  Type.Literal('declined'),
]);
export type PluginShortcutState = Static<typeof PluginShortcutStateSchema>;

export const PluginShortcutSuggestionSchema = Type.Object(
  {
    /** The plugin command (`plg_…`), as `/v1/commands` lists it. */
    commandId: Identifier,
    pluginId: Type.String({ minLength: 1, maxLength: 128 }),
    /**
     * The keys the plugin suggests now, canonical when this platform can register them and as the
     * plugin wrote them otherwise; absent when an update stopped suggesting the keys still
     * accepted.
     */
    suggested: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    state: PluginShortcutStateSchema,
    /** The registered keys while `accepted`; they stay what was accepted across plugin updates. */
    accepted: Type.Optional(
      Type.Object(
        {
          shortcutId: Identifier,
          accelerator: Type.String({ minLength: 1, maxLength: 100 }),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type PluginShortcutSuggestion = Static<typeof PluginShortcutSuggestionSchema>;

export const PluginShortcutListResponseSchema = Type.Object(
  { suggestions: Type.Array(PluginShortcutSuggestionSchema) },
  { additionalProperties: false },
);
export type PluginShortcutListResponse = Static<typeof PluginShortcutListResponseSchema>;

/** `accept` registers the suggested keys; `decline` turns them down, removing them if accepted. */
export const PluginShortcutDecisionRequestSchema = Type.Object(
  { decision: Type.Union([Type.Literal('accept'), Type.Literal('decline')]) },
  { additionalProperties: false },
);
export type PluginShortcutDecisionRequest = Static<typeof PluginShortcutDecisionRequestSchema>;
