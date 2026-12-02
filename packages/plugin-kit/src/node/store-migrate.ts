import { copyFile } from 'node:fs/promises';
import { Value } from 'typebox/value';
import { NormalizedPluginSchema } from '../model/manifest.js';
import { PLUGIN_STORE_VERSION } from '../model/records.js';
import { computeFingerprint } from './fingerprint.js';

/**
 * Store schema migrations. Version 1 files are upgraded in memory on every read until the next
 * write stores version 2; before the first upgrade the original is copied once to
 * `<name>.v1.json` (never overwritten), so a downgrade can restore it by hand.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The stored schema version, or null when the value has none. */
export function storedVersion(value: unknown): unknown {
  return isRecord(value) ? value.version : null;
}

/** Copies a version 1 file to `<name>.v1.json` unless a backup already exists. */
export async function backupLegacyFile(file: string): Promise<void> {
  const backup = file.replace(/\.json$/, '.v1.json');
  try {
    await copyFile(file, backup, 1 /* COPYFILE_EXCL */);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

/** Version 1 commands were all prompt commands without placements. */
function upgradeComponent(value: unknown): unknown {
  return isRecord(value) && value.kind === 'command' && value.handler === undefined
    ? { ...value, handler: { kind: 'prompt' }, placements: [] }
    : value;
}

/**
 * A version 1 registry entry in version 2 form: commands gain their handler, the fingerprint is
 * computed (a version 1 plugin has no runtime, so no file is read) and the history starts empty.
 * Values that do not have the version 1 shape are returned for validation to reject.
 */
async function upgradeInstalled(
  value: unknown,
  revisionDir: (id: string, revision: string) => string,
): Promise<unknown> {
  if (!isRecord(value) || !isRecord(value.plugin) || !Array.isArray(value.plugin.components)) {
    return value;
  }
  const plugin = { ...value.plugin, components: value.plugin.components.map(upgradeComponent) };
  if (!Value.Check(NormalizedPluginSchema, plugin)) return { ...value, plugin };
  const { id, revision } = value;
  if (typeof id !== 'string' || typeof revision !== 'string') return { ...value, plugin };
  const fingerprint = await computeFingerprint(plugin, revisionDir(id, revision));
  return { ...value, plugin, fingerprint, history: [] };
}

export async function upgradeRegistry(
  value: unknown,
  revisionDir: (id: string, revision: string) => string,
): Promise<unknown> {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.plugins)) return value;
  const plugins: unknown[] = [];
  for (const plugin of value.plugins) plugins.push(await upgradeInstalled(plugin, revisionDir));
  return { ...value, version: PLUGIN_STORE_VERSION, plugins };
}

/** Version 1 state had no reviews: every plugin starts with the baseline scope. */
export function upgradeState(value: unknown): unknown {
  if (!isRecord(value) || value.version !== 1) return value;
  return { ...value, version: PLUGIN_STORE_VERSION, reviews: {} };
}
