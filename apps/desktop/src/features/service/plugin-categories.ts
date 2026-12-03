import type { PluginItemKind } from '@atd/agent-contracts';

/** The category tabs of a plugin page, before its Settings tab. */
export type PluginCategory = 'agent' | 'interface' | 'automation';

/**
 * Which tab lists each item kind, in the order the tab lists its kinds: Agent (what the agent can
 * use and what shapes its turns, with Personal's memory and the model presets), Interface (what
 * the plugin adds to the app's windows and menu bar) and Automation (what runs without being asked).
 * Being a record over every kind, a new kind cannot be left without a tab.
 */
const KIND_CATEGORY: Record<PluginItemKind, PluginCategory> = {
  skill: 'agent',
  agent: 'agent',
  command: 'agent',
  mcp: 'agent',
  tool: 'agent',
  hook: 'agent',
  instruction: 'agent',
  rule: 'agent',
  memory: 'agent',
  preset: 'agent',
  view: 'interface',
  surface: 'interface',
  theme: 'interface',
  statusItem: 'interface',
  automation: 'automation',
  trigger: 'automation',
};

const CATEGORIES: readonly PluginCategory[] = ['agent', 'interface', 'automation'];

function isKind(key: string): key is PluginItemKind {
  return Object.hasOwn(KIND_CATEGORY, key);
}

const KINDS = Object.keys(KIND_CATEGORY).filter(isKind);

/** One kind a tab lists: its item count, or null while the count is still being read. */
export interface PluginKindEntry {
  kind: PluginItemKind;
  count: number | null;
}

/** One category tab: its kinds that hold items, and their total (null while any is unknown). */
export interface PluginCategoryTab {
  category: PluginCategory;
  kinds: PluginKindEntry[];
  total: number | null;
}

/**
 * The category tabs a plugin page shows, in tab order. `countOf` says what a plugin holds of one
 * kind: undefined when it holds none, else the entry's count (Personal's memory store counts its
 * saved memories, which may be none). Kinds it does not hold and categories left without kinds are
 * dropped.
 */
export function pluginCategoryTabs(
  countOf: (kind: PluginItemKind) => PluginKindEntry['count'] | undefined,
): PluginCategoryTab[] {
  return CATEGORIES.flatMap((category) => {
    const kinds = KINDS.filter((kind) => KIND_CATEGORY[kind] === category).flatMap(
      (kind): PluginKindEntry[] => {
        const count = countOf(kind);
        return count === undefined ? [] : [{ kind, count }];
      },
    );
    if (!kinds.length) return [];
    const total = kinds.some((entry) => entry.count === null)
      ? null
      : kinds.reduce((sum, entry) => sum + (entry.count ?? 0), 0);
    return [{ category, kinds, total }];
  });
}
