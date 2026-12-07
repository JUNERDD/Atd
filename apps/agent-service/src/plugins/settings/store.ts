import { readFile } from 'node:fs/promises';
import { PluginSettingValueSchema, type PluginSettingValue } from '@atd/agent-contracts';
import type { SecretStore } from '@atd/plugin-kit';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { atomicWrite } from '../../config.js';
import { isErrnoCode } from '../../config-lock.js';
import type { Logger } from '../../logging.js';
import { readServiceId, servicePaths } from '../../storage.js';
import { pluginHostPath } from '../host.js';
import { keyringSecretStore } from '../secrets.js';

/**
 * What the service keeps of each plugin's schema settings (plan T5.7), in the plugin host's
 * directory: plain values in `settings.json`, secrets in the keychain under the plugin's keyring
 * account with a `settings.` prefix (a Claude `userConfig` key cannot contain a dot, so the two
 * never share an entry), and the keys of the secrets that are set, so a removed plugin's
 * secrets can be deleted without its schema.
 */
const PluginEntrySchema = Type.Object({
  values: Type.Record(Type.String({ maxLength: 128 }), PluginSettingValueSchema),
  secrets: Type.Array(Type.String({ maxLength: 128 })),
});
const SettingsFileSchema = Type.Object({
  version: Type.Literal(1),
  plugins: Type.Record(Type.String({ maxLength: 128 }), PluginEntrySchema),
});
type SettingsFile = Static<typeof SettingsFileSchema>;
export type StoredPluginSettings = Static<typeof PluginEntrySchema>;

const EMPTY: StoredPluginSettings = { values: {}, secrets: [] };
const settingsFile = (dataDir: string) => pluginHostPath(dataDir, 'settings.json');
const secretKey = (key: string) => `settings.${key}`;

/** The file, or why it cannot be used: missing reads as empty, anything else as unreadable. */
async function readFileState(dataDir: string): Promise<SettingsFile | Error> {
  let raw: string;
  try {
    raw = await readFile(settingsFile(dataDir), 'utf8');
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) return { version: 1, plugins: {} };
    return error instanceof Error ? error : new Error(String(error));
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Value.Check(SettingsFileSchema, parsed)) return parsed;
  } catch {
    // Reported below like a file of the wrong shape.
  }
  return new Error('The plugin settings file is not valid.');
}

/** Writes per profile run one after another, each reading what the previous one stored. */
const chains = new Map<string, Promise<unknown>>();

export interface SecretChange {
  key: string;
  /** The new secret, or null to delete it. */
  value: string | null;
}

/**
 * One profile's settings store. Reads of an unreadable file answer no values with a warning, so
 * the plugin page and the runtime still work; writes refuse it rather than replace what it held.
 */
export class PluginSettingsStore {
  private constructor(
    private readonly dataDir: string,
    private readonly secrets: SecretStore,
    private readonly log: Logger,
  ) {}

  static async for(dataDir: string, log: Logger): Promise<PluginSettingsStore> {
    const secrets = keyringSecretStore(await readServiceId(servicePaths(dataDir)), log, dataDir);
    return new PluginSettingsStore(dataDir, secrets, log);
  }

  async read(pluginId: string): Promise<StoredPluginSettings> {
    const file = await readFileState(this.dataDir);
    if (file instanceof Error) {
      this.log.warn('Plugin settings could not be read.', { pluginId, error: file.message });
      return EMPTY;
    }
    return file.plugins[pluginId] ?? EMPTY;
  }

  /** A secret's value from the keychain; null when it is not set or the keychain is away. */
  readSecret(pluginId: string, key: string): Promise<string | null> {
    return this.secrets.get(pluginId, secretKey(key));
  }

  /**
   * Stores plain values (`null` clears one) and secrets for one plugin. Secrets reach the
   * keychain first, so a keychain failure leaves the file as it was.
   */
  write(
    pluginId: string,
    values: Readonly<Record<string, PluginSettingValue | null>>,
    secrets: readonly SecretChange[],
  ): Promise<void> {
    return this.serialized(async (file) => {
      const entry = file.plugins[pluginId] ?? { values: {}, secrets: [] };
      const next = { values: { ...entry.values }, secrets: new Set(entry.secrets) };
      for (const change of secrets) {
        if (change.value === null) {
          await this.secrets.delete(pluginId, secretKey(change.key));
          next.secrets.delete(change.key);
        } else {
          await this.secrets.set(pluginId, secretKey(change.key), change.value);
          next.secrets.add(change.key);
        }
      }
      for (const [key, value] of Object.entries(values)) {
        if (value === null) delete next.values[key];
        else next.values[key] = value;
      }
      const stored = { values: next.values, secrets: [...next.secrets].sort() };
      if (Object.keys(stored.values).length === 0 && stored.secrets.length === 0)
        delete file.plugins[pluginId];
      else file.plugins[pluginId] = stored;
      return true;
    });
  }

  /** Forgets a removed plugin: its values and its secrets in the keychain. */
  forget(pluginId: string): Promise<void> {
    return this.serialized(async (file) => {
      const entry = file.plugins[pluginId];
      if (!entry) return false;
      for (const key of entry.secrets) await this.secrets.delete(pluginId, secretKey(key));
      delete file.plugins[pluginId];
      return true;
    });
  }

  /** Runs `change` on the current file after the profile's earlier writes; it answers whether to save. */
  private serialized(change: (file: SettingsFile) => Promise<boolean>): Promise<void> {
    const run = async () => {
      const file = await readFileState(this.dataDir);
      if (file instanceof Error) throw file;
      if (await change(file)) await atomicWrite(settingsFile(this.dataDir), file);
    };
    const previous = chains.get(this.dataDir) ?? Promise.resolve();
    const next = previous.then(run, run);
    chains.set(
      this.dataDir,
      next.catch(() => undefined),
    );
    return next;
  }
}
