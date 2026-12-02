/**
 * Settings window navigation the shell pushes to an open settings window (`contract.ts`). A new
 * window carries the same target in its URL hash instead (`#settings?section=…&plugin=…`). Like
 * the rest of the contract, the export script loads this file with Node's type stripping, so it
 * imports nothing but TypeBox.
 */
import { Type } from 'typebox';

/** agent-contracts `PluginIdSchema`: `builtin:core`, `user`, an installed plugin's id. */
const PluginId = Type.String({ minLength: 1, maxLength: 128 });

export const NativeSettingsEvents = {
  /**
   * Show one plugin's page in Extensions, where its waiting consent requests and permissions are:
   * a click on a plugin notice (`consentNeeded`, plan T0.10) while this window is open.
   */
  'settings.openPlugin': Type.Object({ pluginId: PluginId }, { additionalProperties: false }),
};
