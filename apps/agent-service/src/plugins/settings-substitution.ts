import { settingFields, type PluginSettingValue } from '@atd/agent-contracts';
import type { InstalledPlugin, ResolvedPlugin } from '@atd/plugin-kit';
import type { Logger } from '../logging.js';
import { PluginSettingsStore } from './settings/index.js';

export interface PluginSettingsSubstitution {
  settings: Record<string, PluginSettingValue>;
  sensitiveSettings: Set<string>;
}

/**
 * Reads an installed plugin's stored or default `contributes.settings` scalar values and Keychain
 * `writeOnly` secrets for `${settings.KEY}` MCP transport substitution (`PluginHost.substitution`).
 * Every `writeOnly` field key is listed in `sensitiveSettings` whether or not a value is stored, so
 * URL secret guards and Personal duplication redaction always know which settings are sensitive.
 */
export async function readPluginSettingsSubstitution(
  dataDir: string,
  log: Logger,
  plugin: InstalledPlugin,
): Promise<PluginSettingsSubstitution> {
  const declared = plugin.plugin.atd?.settings;
  const settings: Record<string, PluginSettingValue> = {};
  const sensitiveSettings = new Set<string>();
  if (!declared) return { settings, sensitiveSettings };

  const { fields } = settingFields(declared.schema);
  if (fields.length === 0) return { settings, sensitiveSettings };

  const store = await PluginSettingsStore.for(dataDir, log);
  const stored = await store.read(plugin.id);
  await Promise.all(
    fields.map(async (field) => {
      if (field.control === 'text' && field.secret) {
        sensitiveSettings.add(field.key);
        if (!stored.secrets.includes(field.key)) return;
        const secret = await store.readSecret(plugin.id, field.key);
        if (secret !== null) settings[field.key] = secret;
        return;
      }
      const value = Object.hasOwn(stored.values, field.key)
        ? stored.values[field.key]
        : field.default;
      if (value !== undefined) settings[field.key] = value;
    }),
  );
  return { settings, sensitiveSettings };
}

/** Whether any required `contributes.settings` field of `plugin` lacks both a stored value and a default. */
export async function hasMissingRequiredSettings(
  store: PluginSettingsStore,
  plugin: InstalledPlugin,
): Promise<boolean> {
  const declared = plugin.plugin.atd?.settings;
  if (!declared) return false;
  const requiredFields = settingFields(declared.schema).fields.filter((field) => field.required);
  if (requiredFields.length === 0) return false;
  const stored = await store.read(plugin.id);
  for (const field of requiredFields) {
    if (field.control === 'text' && field.secret) {
      if (!stored.secrets.includes(field.key)) return true;
      continue;
    }
    const value = Object.hasOwn(stored.values, field.key)
      ? stored.values[field.key]
      : field.default;
    if (value === undefined || value === '') return true;
  }
  return false;
}

/** Marks `ResolvedPlugin.needsConfig` when required `contributes.settings` fields are unset. */
export async function applySettingsNeedsConfig(
  dataDir: string,
  log: Logger,
  installed: readonly InstalledPlugin[],
  resolvedPlugins: ResolvedPlugin[],
): Promise<void> {
  const withSettings = installed.filter((plugin) => plugin.plugin.atd?.settings !== undefined);
  if (withSettings.length === 0) return;
  const store = await PluginSettingsStore.for(dataDir, log);
  const missingIds = new Set<string>();
  await Promise.all(
    withSettings.map(async (plugin) => {
      if (await hasMissingRequiredSettings(store, plugin)) missingIds.add(plugin.id);
    }),
  );
  if (missingIds.size === 0) return;
  for (const resolved of resolvedPlugins) {
    if (resolved.origin === 'installed' && missingIds.has(resolved.id)) {
      resolved.needsConfig = true;
    }
  }
}
