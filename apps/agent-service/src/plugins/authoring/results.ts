import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { isPluginName } from '@atd/plugin-kit';

/**
 * The authoring work area (C40 §4, §8), `<dataDir>/plugins/.work/`: one scratch directory per
 * build (`build-<uuid>`, removed when the build ends) and the last build of each plugin
 * (`builds/<pluginId>.json`), which `plugin diagnostics` reads back. The installer never lists
 * `.work`: it is not a plugin name.
 */

/** A scratch directory older than this is a crashed build's leftover. */
const STALE_BUILD_MS = 60 * 60 * 1000;

export function authoringWorkDir(dataDir: string, ...parts: string[]): string {
  return path.join(dataDir, 'plugins', '.work', ...parts);
}

const Lines = Type.Array(Type.String({ maxLength: 4000 }), { maxItems: 200 });

/** What the last build of a plugin did, as `diagnostics` shows it. */
export const BuildRecordSchema = Type.Object(
  {
    at: Type.String({ maxLength: 64 }),
    taskId: Type.String({ maxLength: 128 }),
    summary: Type.String({ maxLength: 500 }),
    /** Published, or stopped before publishing (staging, build or manifest errors). */
    published: Type.Boolean(),
    revision: Type.Optional(Type.String({ maxLength: 64 })),
    /** Why the build published nothing. */
    errors: Type.Optional(Lines),
    /** The end of the builder's output for a failed build. */
    log: Type.Optional(Type.String({ maxLength: 16000 })),
    typecheck: Type.Optional(
      Type.Object(
        {
          ok: Type.Boolean(),
          errorCount: Type.Integer({ minimum: 0 }),
          failure: Type.Optional(Type.String({ maxLength: 4000 })),
          diagnostics: Lines,
        },
        { additionalProperties: false },
      ),
    ),
    /** plugin-kit's diagnostics of the bundle (skipped components, unreadable files). */
    manifest: Type.Optional(Lines),
    notes: Type.Optional(Lines),
  },
  { additionalProperties: false },
);
export type BuildRecord = Static<typeof BuildRecordSchema>;

function recordFile(dataDir: string, pluginId: string): string {
  if (!isPluginName(pluginId)) throw new TypeError(`"${pluginId}" is not a plugin id.`);
  return authoringWorkDir(dataDir, 'builds', `${pluginId}.json`);
}

/** Replaces the plugin's last build record. */
export async function writeBuildRecord(
  dataDir: string,
  pluginId: string,
  record: BuildRecord,
): Promise<void> {
  const file = recordFile(dataDir, pluginId);
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(record)}\n`);
  await rename(temporary, file);
}

/** The plugin's last build record; null when it has none or the file no longer reads as one. */
export async function readBuildRecord(
  dataDir: string,
  pluginId: string,
): Promise<BuildRecord | null> {
  const text = await readFile(recordFile(dataDir, pluginId), 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    },
  );
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return Value.Check(BuildRecordSchema, value) ? value : null;
}

/** Forgets a removed plugin's last build. */
export async function forgetBuildRecord(dataDir: string, pluginId: string): Promise<void> {
  if (isPluginName(pluginId)) await rm(recordFile(dataDir, pluginId), { force: true });
}

/**
 * Removes scratch directories a crashed service left behind. Only ones older than any build
 * runs, so a build of another task in progress keeps its own.
 */
export async function sweepStaleBuilds(dataDir: string, now = Date.now()): Promise<void> {
  const root = authoringWorkDir(dataDir);
  const names = await readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const name of names.filter((entry) => entry.startsWith('build-'))) {
    const dir = path.join(root, name);
    const modified = (await stat(dir).catch(() => null))?.mtimeMs;
    if (modified !== undefined && now - modified > STALE_BUILD_MS)
      await rm(dir, { recursive: true, force: true });
  }
}
