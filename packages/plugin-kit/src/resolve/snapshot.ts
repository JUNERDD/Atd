import { Value } from 'typebox/value';
import { isContentKind, kindRecord } from '../model/kinds.js';
import type { ResolvedCatalog } from '../model/records.js';
import { PluginRunSnapshotSchema, type PluginRunSnapshot } from '../model/snapshot.js';

function emptyContent(): PluginRunSnapshot['content'] {
  return { instruction: [], rule: [], hook: [], tool: [] };
}

/**
 * What one run may use: the revisions of enabled installed plugins that have at least one
 * effective item, the qualified names of effective items grouped by kind and, for the kinds frozen
 * by content (D14), each effective item's revision and content hash. Items keep catalog order
 * (plugin order, then component order), so equal catalogs produce equal snapshots. Every enabled
 * installed plugin must have an entry in `revisions`; one without is left out of `plugins` and
 * its content-frozen items out of `content`.
 */
export function createRunSnapshot(
  catalog: ResolvedCatalog,
  revisions: Record<string, string>,
): PluginRunSnapshot {
  const revisionOf = (id: string) => (Object.hasOwn(revisions, id) ? revisions[id] : undefined);
  const effective = catalog.items.filter((item) => item.enabled);
  const plugins = catalog.plugins.flatMap((plugin) => {
    const revision = revisionOf(plugin.id);
    const used =
      plugin.origin === 'installed' &&
      plugin.enabled &&
      effective.some((item) => item.pluginId === plugin.id);
    return used && revision !== undefined ? [{ id: plugin.id, revision }] : [];
  });
  const items: PluginRunSnapshot['items'] = kindRecord(() => []);
  const content = emptyContent();
  for (const item of effective) {
    items[item.kind].push(item.name);
    const revision = revisionOf(item.pluginId);
    if (!isContentKind(item.kind) || item.contentHash === undefined || revision === undefined) {
      continue;
    }
    content[item.kind].push({ name: item.name, revision, hash: item.contentHash });
  }
  return { plugins, items, content };
}

/**
 * Reads a stored run snapshot. Snapshots written before a kind existed lack its key (and the
 * whole `content` map); missing keys are read as empty sets, so an old run gains nothing new.
 * Returns null when the value is not a snapshot at all.
 */
export function parseRunSnapshot(value: unknown): PluginRunSnapshot | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const stored = new Map(Object.entries(value));
  const storedItems = stored.get('items');
  const storedContent = stored.get('content');
  const itemsMap =
    typeof storedItems === 'object' && storedItems !== null && !Array.isArray(storedItems)
      ? new Map(Object.entries(storedItems))
      : new Map<string, unknown>();
  const contentMap =
    typeof storedContent === 'object' && storedContent !== null && !Array.isArray(storedContent)
      ? new Map(Object.entries(storedContent))
      : new Map<string, unknown>();
  const candidate = {
    plugins: stored.get('plugins'),
    items: kindRecord((kind) => itemsMap.get(kind) ?? []),
    content: {
      instruction: contentMap.get('instruction') ?? [],
      rule: contentMap.get('rule') ?? [],
      hook: contentMap.get('hook') ?? [],
      tool: contentMap.get('tool') ?? [],
    },
  };
  return Value.Check(PluginRunSnapshotSchema, candidate) ? candidate : null;
}
