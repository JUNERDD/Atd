import type { RuntimeEvent } from '@atd/agent-contracts';
import type { Logger } from '../../logging.js';
import { PluginHost } from '../host.js';
import { pluginTextLanguage } from '../item-text.js';
import { PluginSettingsStore, runtimeSettingValues } from '../settings/index.js';

/**
 * The plugin's settings as its runtime receives them (`atd.settings`): its schema settings
 * (settings/index.ts) and its stored config values, secrets and sensitive values read from the
 * keychain, since they are the plugin's own (an API key it calls with). A `userConfig` value wins
 * over a schema setting of the same key, as the plugin page's diagnostic says. A plugin no longer
 * installed has none.
 */
export async function settingsEvent(
  dataDir: string,
  pluginId: string,
  log: Logger,
): Promise<RuntimeEvent> {
  const host = await PluginHost.for(dataDir, log);
  const installed = (await host.installer.list()).find((plugin) => plugin.id === pluginId);
  if (!installed) return { kind: 'settings', values: {} };
  const [settings, config] = await Promise.all([
    PluginSettingsStore.for(dataDir, log).then((store) => runtimeSettingValues(store, installed)),
    host.installer.readConfig(pluginId, installed.plugin.userConfig),
  ]);
  return { kind: 'settings', values: { ...settings, ...config } };
}

/** The language plugin texts use (`atd.t`), the app's language setting or the system's. */
export async function languageEvent(dataDir: string, log: Logger): Promise<RuntimeEvent> {
  return { kind: 'language', language: await pluginTextLanguage(dataDir, log) };
}

/**
 * What a runtime receives once it reported ready and before its first request (T3.6): its
 * settings, then the language. Its `onStart` has run by then, so the SDK's `atd.settings` reads
 * wait for this first push. Later pushes follow a config or settings write or a language change
 * (plugin-services.ts).
 */
export async function startEvents(
  dataDir: string,
  pluginId: string,
  log: Logger,
): Promise<RuntimeEvent[]> {
  return Promise.all([settingsEvent(dataDir, pluginId, log), languageEvent(dataDir, log)]);
}
