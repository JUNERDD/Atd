import {
  checkSettingValue,
  settingFields,
  type PluginSettings,
  type PluginSettingsRequest,
  type PluginSettingValue,
  type SettingField,
} from '@atd/agent-contracts';
import type { AtdSettings, InstalledPlugin, PluginDiagnostic } from '@atd/plugin-kit';
import { localizedSettingsSchema } from './schema-text.js';
import type { PluginSettingsStore, SecretChange } from './store.js';

export { PluginSettingsStore } from './store.js';

/** The plugin's declared settings (best.atd `contributes.settings`), if any. */
function declared(installed: InstalledPlugin): AtdSettings | undefined {
  return installed.plugin.atd?.settings;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The value a field holds: the stored one, else its default. */
function effective(
  field: SettingField,
  stored: Readonly<Record<string, PluginSettingValue>>,
): PluginSettingValue | undefined {
  return Object.hasOwn(stored, field.key) ? stored[field.key] : field.default;
}

/**
 * `PluginDetail.settings` for an installed plugin that declares a schema, and what the page
 * should know about it: properties Atd cannot edit, settings that share a `userConfig` key (the
 * `userConfig` value wins for the runtime), and required settings without a value. Each field
 * reports whether the user stored a value and, unless it is a secret, the value in effect.
 */
export async function pluginSettingsView(
  store: PluginSettingsStore,
  installed: InstalledPlugin,
  language: string,
): Promise<{ settings?: PluginSettings; diagnostics: PluginDiagnostic[] }> {
  const settings = declared(installed);
  if (!settings) return { diagnostics: [] };
  const { schema, source: path } = settings;
  const { fields, unsupported } = settingFields(schema);
  const stored = await store.read(installed.id);
  const diagnostics: PluginDiagnostic[] = unsupported.map(({ key }) => ({
    level: 'warning',
    code: 'invalid-component',
    message: `Setting "${key}" can't be edited in Atd; the plugin gets its default.`,
    path,
  }));
  const configKeys = new Set(installed.plugin.userConfig.map((option) => option.key));
  const values: PluginSettings['values'] = {};
  for (const field of fields) {
    if (configKeys.has(field.key))
      diagnostics.push({
        level: 'warning',
        code: 'collision',
        message: `Setting "${field.key}" has the name of a userConfig option, whose value the plugin receives.`,
        path,
      });
    const secret = field.control === 'text' && field.secret;
    const value = secret ? undefined : effective(field, stored.values);
    const set = secret
      ? stored.secrets.includes(field.key)
      : Object.hasOwn(stored.values, field.key);
    values[field.key] = value === undefined ? { set } : { set, value };
    if (field.required && (secret ? !set : value === undefined))
      diagnostics.push({
        level: 'warning',
        code: 'needs-config',
        message: `Setting "${field.key}" is required and has no value.`,
        path,
      });
  }
  return {
    settings: {
      schema: localizedSettingsSchema(schema, installed.plugin.atd?.locales, language),
      values,
    },
    diagnostics,
  };
}

/**
 * Checks a write against the declared schema and stores it: every key must be an editable
 * field, every value must fit its property's schema, and a required field without a default
 * cannot be cleared. Throws `TypeError` (a 400) naming the first problem; nothing is stored then.
 */
export async function writePluginSettings(
  store: PluginSettingsStore,
  installed: InstalledPlugin,
  values: PluginSettingsRequest['values'],
): Promise<void> {
  const settings = declared(installed);
  if (!settings) throw new TypeError(`Invalid request: "${installed.id}" declares no settings.`);
  const fields = new Map(settingFields(settings.schema).fields.map((field) => [field.key, field]));
  const plain: Record<string, PluginSettingValue | null> = {};
  const secrets: SecretChange[] = [];
  for (const [key, value] of Object.entries(values)) {
    const field = fields.get(key);
    if (!field) throw new TypeError(`Invalid setting: "${key}" is not a setting Atd can edit.`);
    if (value === null) {
      if (field.required && field.default === undefined)
        throw new TypeError(`Invalid setting: "${key}" is required.`);
    } else {
      const problem = checkSettingValue(field, value);
      if (problem) throw new TypeError(`Invalid setting: "${key}" ${problem.message}.`);
    }
    if (field.control !== 'text' || !field.secret) plain[key] = value;
    else if (value === null || typeof value === 'string') secrets.push({ key, value });
  }
  await store.write(installed.id, plain, secrets);
}

/**
 * What the runtime receives for its schema settings (`atd.settings`): each editable field's
 * stored value or default, secrets read from the keychain, and the defaults of the properties
 * Atd cannot edit. Fields without either are absent.
 */
export async function runtimeSettingValues(
  store: PluginSettingsStore,
  installed: InstalledPlugin,
): Promise<Record<string, unknown>> {
  const settings = declared(installed);
  if (!settings) return {};
  const { fields, unsupported } = settingFields(settings.schema);
  const stored = await store.read(installed.id);
  const values: Record<string, unknown> = {};
  const { properties } = settings.schema;
  for (const { key } of unsupported) {
    const property = isRecord(properties) ? properties[key] : undefined;
    // The runtime event takes keys of at most 128 characters.
    if (isRecord(property) && property.default !== undefined && key.length <= 128)
      values[key] = property.default;
  }
  for (const field of fields) {
    if (field.control === 'text' && field.secret) {
      if (!stored.secrets.includes(field.key)) continue;
      const secret = await store.readSecret(installed.id, field.key);
      if (secret !== null) values[field.key] = secret;
      continue;
    }
    const value = effective(field, stored.values);
    if (value !== undefined) values[field.key] = value;
  }
  return values;
}
