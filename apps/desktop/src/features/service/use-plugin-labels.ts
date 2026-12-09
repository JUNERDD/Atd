import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginItemKind, PluginSummary } from '@atd/agent-contracts';
import { buildCatalogMap, resolveCatalogEntryForPlugin } from './extension-filter-model';
import type { PluginSourceBadge } from './plugin-rows';
import { pickMarketplaceText, useMarketplaceCatalog } from './use-marketplace-catalog';

type HostKey = 'core' | 'personal' | 'shared';

/** Host plugins this app ships, named in the UI language rather than the service's English. */
const HOST_KEYS = new Map<string, HostKey>([
  ['builtin:core', 'core'],
  ['user', 'personal'],
  ['shared:agents-skills', 'shared'],
]);

/**
 * Every item kind in the order a plugin's contents are summarized: the kinds its page lists, in
 * the page's order, then the rest. Being a record over every kind, a new kind cannot be left out.
 */
const KIND_ORDER: Record<PluginItemKind, true> = {
  command: true,
  skill: true,
  agent: true,
  mcp: true,
  memory: true,
  preset: true,
  instruction: true,
  rule: true,
  theme: true,
  automation: true,
  tool: true,
  hook: true,
  view: true,
  surface: true,
  statusItem: true,
  trigger: true,
};

function isKind(key: string): key is PluginItemKind {
  return Object.hasOwn(KIND_ORDER, key);
}

const KINDS = Object.keys(KIND_ORDER).filter(isKind);

/** The kinds a plugin bundle holds as components (Personal's memory is not one). */
export type PluginComponentKind = Exclude<PluginItemKind, 'memory'>;
export const COMPONENT_KINDS = KINDS.filter(
  (kind): kind is PluginComponentKind => kind !== 'memory',
);

/**
 * How a plugin reads in the list, its page and search: its name and description (translated for
 * host plugins and localized from the official marketplace catalog for installed non-app catalog
 * plugins, falling back to the manifest text when absent or loading), a plural-aware contents
 * summary, and its source label.
 */
export function usePluginLabels() {
  const { t, i18n } = useTranslation('settings');
  const language = i18n.resolvedLanguage ?? i18n.language;
  const catalog = useMarketplaceCatalog();
  const catalogById = useMemo(() => buildCatalogMap(catalog.plugins), [catalog.plugins]);

  const catalogEntryFor = (
    plugin: Pick<PluginSummary, 'id'> & Partial<Pick<PluginSummary, 'origin' | 'source' | 'app'>>,
  ) =>
    resolveCatalogEntryForPlugin(
      {
        id: plugin.id,
        origin: plugin.origin ?? 'installed',
        ...(plugin.source !== undefined ? { source: plugin.source } : {}),
        ...(plugin.app !== undefined ? { app: plugin.app } : {}),
      },
      catalogById,
    );

  const summary = (counts: PluginSummary['counts']) =>
    KINDS.flatMap((kind) => {
      if (!counts[kind]) return [];
      // Memory is one store, so it is named rather than counted.
      if (kind === 'memory') return [t('extensions.plugins.kinds.memory')];
      return [t(`extensions.plugins.count.${kind}`, { count: counts[kind] })];
    }).join(' · ');

  return {
    name(
      plugin: Pick<PluginSummary, 'id' | 'name' | 'displayName'> &
        Partial<Pick<PluginSummary, 'origin' | 'source' | 'app'>>,
    ): string {
      const key = HOST_KEYS.get(plugin.id);
      if (key) return t(`extensions.plugins.host.${key}.name`);
      const entry = catalogEntryFor(plugin);
      if (entry) return pickMarketplaceText(entry.title, language);
      return plugin.displayName || plugin.name;
    },
    description(
      plugin: Pick<PluginSummary, 'id' | 'description'> &
        Partial<Pick<PluginSummary, 'origin' | 'source' | 'app'>>,
    ): string {
      const key = HOST_KEYS.get(plugin.id);
      if (key) return t(`extensions.plugins.host.${key}.description`);
      const entry = catalogEntryFor(plugin);
      if (entry) return pickMarketplaceText(entry.tagline, language);
      return plugin.description;
    },
    /** "2 commands · 3 skills · Memory · 1 rule"; empty kinds are left out. */
    contents(counts: PluginSummary['counts']): string {
      return summary(counts) || t('extensions.plugins.noContents');
    },
    /** "3 skills" for a count of one kind of component. */
    count(kind: PluginComponentKind, count: number): string {
      return t(`extensions.plugins.count.${kind}`, { count });
    },
    source(badge: PluginSourceBadge): string {
      return t(`extensions.plugins.source.${badge}`);
    },
  };
}
