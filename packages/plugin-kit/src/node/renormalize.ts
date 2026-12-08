import { realpath } from 'node:fs/promises';
import { Value } from 'typebox/value';
import { InvalidPluginError, normalizePlugin } from '../formats/index.js';
import { NormalizedPluginSchema, type NormalizedPlugin } from '../model/manifest.js';
import type { InstalledPlugin } from '../model/records.js';
import { currentScope, reviewStatus } from '../resolve/review.js';
import { sourceFallbackName } from './fetch.js';
import { computeFingerprint } from './fingerprint.js';
import { createNodeFs } from './fs.js';
import { exists, type InstallerContext } from './lifecycle.js';

/** What `renormalize` changed and which plugins now wait for a review. */
export interface RenormalizeResult {
  /** Plugins whose stored model or fingerprint changed. */
  changed: string[];
  /**
   * Plugins whose current scope their reviewed scope does not cover: their permissions,
   * executables or kinds grew (including kinds a newer adapter recognizes). Only the reviewed
   * part runs until `acceptReview`.
   */
  needsReview: string[];
}

/** A revision's model under the current adapters, or why it no longer loads as its record. */
type Renormalized = { plugin: NormalizedPlugin } | { problem: string; error?: string };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Normalizes a published revision again with the fallback name its recorded source gave it at
 * install time. What would not install as this record today (missing files, a rejected bundle,
 * another plugin name, an invalid model) or fails unexpectedly comes back as a problem.
 */
async function normalizeRevision(
  context: InstallerContext,
  record: InstalledPlugin,
): Promise<Renormalized> {
  let plugin: NormalizedPlugin;
  try {
    const root = context.paths.revision(record.id, record.revision);
    if (!(await exists(root))) return { problem: 'The installed files are missing.' };
    const fallbackName = sourceFallbackName(record.source);
    plugin = await normalizePlugin(createNodeFs(root), { fallbackName });
  } catch (error) {
    if (error instanceof InvalidPluginError) return { problem: error.message };
    return { problem: 'The installed files could not be read.', error: messageOf(error) };
  }
  if (plugin.manifest.name !== record.id) {
    return { problem: `The installed files now load as a plugin named "${plugin.manifest.name}".` };
  }
  if (!Value.Check(NormalizedPluginSchema, plugin)) {
    return { problem: 'The installed files do not produce a valid plugin.' };
  }
  return { plugin };
}

/**
 * The model of a plugin whose revision no longer loads: no components and no Atd extension, so
 * nothing an earlier adapter accepted keeps running, and one error saying why. Its manifest and
 * user config stay, so Settings still shows the plugin and uninstalling it still finds its
 * secrets.
 */
function unloaded(stored: NormalizedPlugin, problem: string): NormalizedPlugin {
  const message = `${problem} The plugin's items stay unavailable until it is updated or reinstalled.`;
  return {
    format: stored.format,
    manifest: stored.manifest,
    components: [],
    userConfig: stored.userConfig,
    diagnostics: [{ level: 'error', code: 'invalid-manifest', message: message.slice(0, 2000) }],
  };
}

/**
 * Migrates the store to the current schema, then normalizes every installed revision again and
 * stores each model and fingerprint that changed (installer `renormalize`). It holds the mutex
 * throughout, so no install, uninstall or garbage collection changes a record or removes its
 * revision meanwhile; the registry is written only when something changed. Reviews are never
 * changed here: a revision that now asks for more needs review.
 */
export function renormalizeInstalled(context: InstallerContext): Promise<RenormalizeResult> {
  const { store, logger } = context;
  return context.mutex.run(async () => {
    await store.migrate();
    const registry = await store.readRegistry();
    const state = await store.readState();
    const changed: string[] = [];
    const needsReview: string[] = [];
    for (const [index, record] of registry.plugins.entries()) {
      const outcome = await normalizeRevision(context, record);
      if ('problem' in outcome) {
        const { problem, error } = outcome;
        logger.warn('An installed plugin no longer loads; its items stay unavailable', {
          pluginId: record.id,
          revision: record.revision,
          problem,
          ...(error === undefined ? {} : { error }),
        });
      }
      const plugin =
        'plugin' in outcome ? outcome.plugin : unloaded(record.plugin, outcome.problem);
      const root = context.paths.revision(record.id, record.revision);
      const revisionRoot = 'plugin' in outcome ? await realpath(root) : root;
      // An unloaded model has no runtime, so its fingerprint reads no files.
      const fingerprint = await computeFingerprint(plugin, revisionRoot);
      const reviewed = Object.hasOwn(state.reviews, record.id)
        ? state.reviews[record.id]
        : undefined;
      if (reviewStatus(currentScope(plugin, fingerprint), reviewed).state === 'needs-review') {
        needsReview.push(record.id);
      }
      if (Value.Equal(plugin, record.plugin) && Value.Equal(fingerprint, record.fingerprint)) {
        continue;
      }
      registry.plugins[index] = { ...record, plugin, fingerprint };
      changed.push(record.id);
    }
    if (needsReview.length > 0) logger.info('Installed plugins wait for a review', { needsReview });
    if (changed.length === 0) return { changed, needsReview };
    await store.writeRegistry(registry);
    logger.info('Installed plugins were normalized again with the current adapters', { changed });
    return { changed, needsReview };
  });
}
