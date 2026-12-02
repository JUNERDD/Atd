import { createHash } from 'node:crypto';
import path from 'node:path';
import { isContentKind } from '../model/kinds.js';
import type { NormalizedPlugin } from '../model/manifest.js';
import type { PluginFingerprint } from '../model/review.js';
import {
  contentHashInput,
  itemKey,
  permissionsHashInput,
  pluginExecutables,
  pluginPermissions,
  runtimeExecutable,
} from '../resolve/executables.js';
import { hashTree } from './hash.js';

/** Lowercase hex SHA-256 of UTF-8 text. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Hashes one normalized revision in `root`: the permissions hash over the permissions and the
 * executables (the runtime by entry path only, C3 v2), the runtime's content hash (the entry's
 * directory, so bundled chunks next to the entry count too; it binds only the trusted tier), and
 * the content hash of every item a run freezes by content. Reads files only for the runtime;
 * never runs anything.
 */
export async function computeFingerprint(
  plugin: NormalizedPlugin,
  root: string,
): Promise<PluginFingerprint> {
  const entry = plugin.atd?.runtime?.entry;
  const runtimeContentHash =
    entry === undefined ? null : await hashTree(path.join(root, path.posix.dirname(entry)));
  const executables = pluginExecutables(
    plugin,
    entry === undefined ? null : runtimeExecutable(entry),
  );
  const content: Record<string, string> = {};
  for (const component of plugin.components) {
    if (isContentKind(component.kind)) {
      content[itemKey(component)] = sha256Hex(contentHashInput(component, runtimeContentHash));
    }
  }
  return {
    permissionsHash: sha256Hex(permissionsHashInput(pluginPermissions(plugin), executables)),
    executables,
    ...(runtimeContentHash === null ? {} : { runtimeContentHash }),
    content,
  };
}
