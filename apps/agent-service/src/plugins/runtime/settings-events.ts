import type { RuntimeEvent } from '@atd/agent-contracts';
import type { Logger } from '../../logging.js';
import { PluginHost } from '../host.js';
import { pluginTextLanguage } from '../item-text.js';

/**
 * The plugin's settings as its runtime receives them (`atd.settings`): its stored config values,
 * sensitive ones read from the keychain, since they are the plugin's own (an API key it calls
 * with). A plugin no longer installed has none.
 */
export async function settingsEvent(
  dataDir: string,
  pluginId: string,
  log: Logger,
): Promise<RuntimeEvent> {
  const host = await PluginHost.for(dataDir, log);
  const installed = (await host.installer.list()).find((plugin) => plugin.id === pluginId);
  const values = installed
    ? await host.installer.readConfig(pluginId, installed.plugin.userConfig)
    : {};
  return { kind: 'settings', values };
}

/** The language plugin texts use (`atd.t`), the app's language setting or the system's. */
export async function languageEvent(dataDir: string, log: Logger): Promise<RuntimeEvent> {
  return { kind: 'language', language: await pluginTextLanguage(dataDir, log) };
}

/**
 * What a runtime receives once it reported ready and before its first request (T3.6): its
 * settings, then the language. Its `onStart` has run by then, so the SDK's `atd.settings` reads
 * wait for this first push. Later pushes follow a config write or a language change
 * (plugin-services.ts).
 */
export async function startEvents(
  dataDir: string,
  pluginId: string,
  log: Logger,
): Promise<RuntimeEvent[]> {
  return Promise.all([settingsEvent(dataDir, pluginId, log), languageEvent(dataDir, log)]);
}
