/**
 * Settings window navigation the shell pushes to an open settings window (`contract.ts`). A new
 * window carries the same target in its URL hash instead (`#settings?section=…&plugin=…` or
 * `…&review=…`). Like the rest of the contract, the export script loads this file with Node's type
 * stripping, so it imports nothing but TypeBox.
 */
import { Type } from 'typebox';

/** agent-contracts `PluginIdSchema`: `builtin:core`, `user`, an installed plugin's id. */
const PluginId = Type.String({ minLength: 1, maxLength: 128 });
/** agent-contracts `PluginPreviewIdSchema`: a preview id as plugin-kit's installer makes them. */
const PreviewId = Type.String({ pattern: '^[A-Za-z0-9-]{1,64}$' });

export const NativeSettingsEvents = {
  /**
   * Show one plugin's page in Extensions, where its waiting consent requests and permissions are:
   * a click on a plugin notice (`consentNeeded`, plan T0.10) while this window is open.
   */
  'settings.openPlugin': Type.Object({ pluginId: PluginId }, { additionalProperties: false }),
  /**
   * Show the install review of a preview the service made outside this window (`atd plugin push`,
   * the service's `shell.present`) while this window is open; nothing installs until Install.
   */
  'settings.openPluginReview': Type.Object(
    { previewId: PreviewId },
    { additionalProperties: false },
  ),
};
