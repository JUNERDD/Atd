import { cp, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { PLUGIN_TEMPLATE_DIR } from '@atd/app-kit/node';
import { SOURCE_SNAPSHOT } from './bundle.js';

/**
 * `plugin scaffold` (C40 §1): fills an empty or missing folder of the task with the plugin
 * template, or with the source snapshot of a published revision so a later task can change a
 * plugin another one built. A folder that holds anything is never written to.
 */

export interface ScaffoldResult {
  created: boolean;
  /** The files written, relative to the folder, sorted. */
  files: string[];
  note?: string;
}

/** Every file under `dir`, relative and with `/` separators, sorted. */
async function filesOf(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    )
    .sort();
}

/**
 * The source snapshot of an installed revision (`revisionDir`); refuses a revision without one,
 * such as a plugin published before the `plugin` tool existed.
 */
export async function snapshotOf(revisionDir: string, pluginId: string): Promise<string> {
  const snapshot = path.join(revisionDir, SOURCE_SNAPSHOT);
  if (!(await stat(snapshot).catch(() => null))?.isDirectory())
    throw new Error(
      `"${pluginId}" has no source snapshot to restore; it was not built by plugin build.`,
    );
  return snapshot;
}

/** Copies `from` (the template by default) into `target` when it is missing or empty. */
export async function scaffoldPlugin(
  target: string,
  from = PLUGIN_TEMPLATE_DIR,
): Promise<ScaffoldResult> {
  const existing = await readdir(target).catch(() => null);
  if (existing && existing.length > 0)
    return { created: false, files: [], note: 'The folder is not empty; nothing was written.' };
  await cp(from, target, { recursive: true, errorOnExist: true, force: false });
  return { created: true, files: await filesOf(target) };
}
