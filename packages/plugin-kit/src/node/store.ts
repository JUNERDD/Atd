import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Type, type Static, type TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { isPluginName } from '../model/names.js';
import {
  PLUGIN_STORE_VERSION,
  PluginRegistryFileSchema,
  PluginStateFileSchema,
  type PluginRegistryFile,
  type PluginStateFile,
} from '../model/records.js';
import { backupLegacyFile, storedVersion, upgradeRegistry, upgradeState } from './store-migrate.js';

/** Revisions each active run froze (`refs.json`); GC keeps every revision listed here. */
export const PluginRefsFileSchema = Type.Object(
  {
    version: Type.Literal(1),
    runs: Type.Record(
      Type.String(),
      Type.Array(
        Type.Object(
          { id: Type.String(), revision: Type.String() },
          { additionalProperties: false },
        ),
      ),
    ),
  },
  { additionalProperties: false },
);
export type PluginRefsFile = Static<typeof PluginRefsFileSchema>;

/** A registry, state, refs or preview file exists but is unreadable; it is left untouched. */
export class PluginStoreError extends Error {
  constructor(
    readonly file: string,
    detail: string,
  ) {
    super(`${file} is malformed and was left unchanged: ${detail}`);
    this.name = 'PluginStoreError';
  }
}

const REVISION_PATTERN = /^[0-9a-f]{16,64}$/;

/** Absolute locations inside the installer root. Ids and revisions are validated before use. */
export function storePaths(root: string) {
  const pluginDir = (base: string, id: string) => {
    if (!isPluginName(id)) throw new Error(`"${id}" is not an installable plugin id.`);
    return path.join(root, base, id);
  };
  return {
    registry: path.join(root, 'registry.json'),
    state: path.join(root, 'state.json'),
    refs: path.join(root, 'refs.json'),
    revisions: path.join(root, 'revisions'),
    staging: path.join(root, 'staging'),
    pluginRevisions: (id: string) => pluginDir('revisions', id),
    revision(id: string, revision: string) {
      if (!REVISION_PATTERN.test(revision)) throw new Error(`"${revision}" is not a revision.`);
      return path.join(pluginDir('revisions', id), revision);
    },
    data: (id: string) => pluginDir('data', id),
  };
}
export type StorePaths = ReturnType<typeof storePaths>;

/** Parses a JSON file; undefined when it does not exist. */
async function readJsonValue(file: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new PluginStoreError(file, (error as Error).message);
  }
}

function validated<S extends TSchema>(file: string, schema: S, value: unknown): Static<S> {
  if (!Value.Check(schema, value)) {
    const [first] = [...Value.Errors(schema, value)];
    throw new PluginStoreError(file, first ? `${first.instancePath} ${first.message}` : 'invalid');
  }
  return value;
}

/** Reads and validates a JSON file; a missing file yields `empty()`. */
export async function readJsonFile<S extends TSchema, E = Static<S>>(
  file: string,
  schema: S,
  empty: () => E,
): Promise<Static<S> | E> {
  const value = await readJsonValue(file);
  return value === undefined ? empty() : validated(file, schema, value);
}

/**
 * Reads a versioned store file: a version 1 file is backed up once (`<name>.v1.json`) and
 * upgraded in memory by `upgrade`; the result must match the current schema.
 */
async function readStoreFile<S extends TSchema>(
  file: string,
  schema: S,
  empty: () => Static<S>,
  upgrade: (value: unknown) => unknown,
): Promise<{ value: Static<S>; migrated: boolean }> {
  const stored = await readJsonValue(file);
  if (stored === undefined) return { value: empty(), migrated: false };
  if (storedVersion(stored) !== 1)
    return { value: validated(file, schema, stored), migrated: false };
  await backupLegacyFile(file);
  return { value: validated(file, schema, await upgrade(stored)), migrated: true };
}

/** Writes JSON through a synced temporary file and a rename, so readers never see a torn file. */
export async function writeJsonFile(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'w');
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export const emptyRegistry = (): PluginRegistryFile => ({
  version: PLUGIN_STORE_VERSION,
  plugins: [],
});
export const emptyState = (): PluginStateFile => ({
  version: PLUGIN_STORE_VERSION,
  disabled: [],
  items: {},
  config: {},
  reviews: {},
});
export const emptyRefs = (): PluginRefsFile => ({ version: 1, runs: {} });

/** Typed access to the three installer files. Callers serialize read-modify-write cycles. */
export function createStore(paths: StorePaths) {
  const registry = () =>
    readStoreFile(paths.registry, PluginRegistryFileSchema, emptyRegistry, (value) =>
      upgradeRegistry(value, (id, revision) => paths.revision(id, revision)),
    );
  const state = () => readStoreFile(paths.state, PluginStateFileSchema, emptyState, upgradeState);
  return {
    readRegistry: async () => (await registry()).value,
    writeRegistry: (value: PluginRegistryFile) => writeJsonFile(paths.registry, value),
    readState: async () => (await state()).value,
    writeState: (value: PluginStateFile) => writeJsonFile(paths.state, value),
    readRefs: () => readJsonFile(paths.refs, PluginRefsFileSchema, emptyRefs),
    writeRefs: (value: PluginRefsFile) => writeJsonFile(paths.refs, value),
    /** Applies `change` to a fresh copy of the state and writes it. */
    async updateState(change: (state: PluginStateFile) => void): Promise<void> {
      const { value } = await state();
      change(value);
      await writeJsonFile(paths.state, value);
    },
    /**
     * Rewrites version 1 registry and state files as version 2 (after their one-time backup).
     * Callers hold the installer mutex; files already at version 2 are left untouched.
     */
    async migrate(): Promise<void> {
      const currentRegistry = await registry();
      if (currentRegistry.migrated) await writeJsonFile(paths.registry, currentRegistry.value);
      const currentState = await state();
      if (currentState.migrated) await writeJsonFile(paths.state, currentState.value);
    },
  };
}
export type Store = ReturnType<typeof createStore>;
