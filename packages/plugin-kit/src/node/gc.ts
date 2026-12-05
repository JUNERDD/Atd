import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { PluginRegistryFile } from '../model/records.js';
import type { PluginRefsFile } from './store.js';

async function listDirs(directory: string): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** A plugin revision something still uses. */
export interface RevisionRef {
  id: string;
  revision: string;
}

/**
 * Deletes every `revisions/<id>/<revision>` that is not a plugin's current revision, not one of an
 * agent source's published revisions (kept for rollback), not frozen by a run and not in
 * `retained` (revisions the host still uses, such as resident runtimes), then any `revisions/<id>`
 * left empty. Returns the removed `<id>/<revision>`s.
 */
export async function collectGarbage(
  revisionsRoot: string,
  registry: PluginRegistryFile,
  refs: PluginRefsFile,
  retained: Iterable<RevisionRef> = [],
): Promise<string[]> {
  const keep = new Set<string>();
  const add = (ref: RevisionRef) => keep.add(`${ref.id}/${ref.revision}`);
  for (const plugin of registry.plugins) {
    add(plugin);
    for (const published of plugin.history) add({ id: plugin.id, revision: published.revision });
  }
  for (const run of Object.values(refs.runs)) {
    for (const ref of run) add(ref);
  }
  for (const ref of retained) add(ref);
  const removed: string[] = [];
  for (const id of await listDirs(revisionsRoot)) {
    const pluginDir = path.join(revisionsRoot, id);
    const revisions = await listDirs(pluginDir);
    let kept = 0;
    for (const revision of revisions) {
      if (keep.has(`${id}/${revision}`)) {
        kept += 1;
        continue;
      }
      await rm(path.join(pluginDir, revision), { recursive: true, force: true });
      removed.push(`${id}/${revision}`);
    }
    if (kept === 0) await rm(pluginDir, { recursive: true, force: true });
  }
  return removed;
}
