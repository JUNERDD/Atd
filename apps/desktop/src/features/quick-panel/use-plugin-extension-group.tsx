import { Blocks } from 'lucide-react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { rankByQuery } from '@atd/ui/lib/fuzzy-match';
import type { MarketplaceCatalogEntry, PluginSummary } from '@atd/agent-contracts';
import type { Chip } from '../composer-editor/draft';
import type { ComposerEditorCommands } from '../composer-editor/editor-commands';
import type { ExtensionMcpRow } from '../service/extension-rows';
import { MarketplaceBrand } from '../service/marketplace-brand';
import { pickMarketplaceText } from '../service/use-marketplace-catalog';
import type { QuickGroup, QuickOption } from './quick-options';
import { isReferablePlugin, type ServiceListView } from './use-service-lists';

export { isReferablePlugin };

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function pluginStatus(
  plugin: PluginSummary,
  entry: MarketplaceCatalogEntry | undefined,
  mcpRows: readonly ExtensionMcpRow[],
  t: TFunction<'panel'>,
): string | undefined {
  if (!plugin.enabled) return t('quickPanel.pluginStates.off');
  if (plugin.needsConfig) return t('quickPanel.pluginStates.needsConfig');
  const active = mcpRows.filter((row) => !row.disabled);
  if (
    active.some(
      (row) =>
        row.approval === 'required' ||
        row.approval === 'changed' ||
        row.state === 'approval_required',
    ) ||
    entry?.connectionState === 'needs_approval'
  ) {
    return t('quickPanel.pluginStates.approvalRequired');
  }
  if (
    active.some((row) => row.state === 'auth_required') ||
    entry?.connectionState === 'auth_required'
  ) {
    return t('quickPanel.pluginStates.authRequired');
  }
  if (active.some((row) => row.state === 'error') || entry?.connectionState === 'error') {
    return t('quickPanel.pluginStates.error');
  }
  if (
    (active.length > 0 && active.every((row) => row.state === 'ready')) ||
    entry?.connectionState === 'ready'
  ) {
    return t('quickPanel.pluginStates.connected');
  }
  return undefined;
}

/**
 * Installed extensions as a first-class `@` mention group. Enriches installed plugins with
 * marketplace titles, taglines, and brand marks when present, while still rendering immediately
 * from `PluginSummary` for non-catalog plugins or while the catalog is loading.
 */
export function usePluginExtensionGroup({
  query,
  editor,
  plugins,
  catalog,
  mcp,
  accepts,
}: {
  query: string;
  editor: ComposerEditorCommands;
  plugins: ServiceListView<PluginSummary>;
  catalog: ServiceListView<MarketplaceCatalogEntry>;
  mcp: ServiceListView<ExtensionMcpRow>;
  accepts: (chip: Chip) => boolean;
}): {
  group: QuickGroup;
  coveredPluginIds: ReadonlySet<string>;
  loading: boolean;
} {
  const { t, i18n } = useTranslation('panel');
  const language = i18n.resolvedLanguage ?? i18n.language;
  const isZh = language.toLowerCase().startsWith('zh');

  const catalogById = new Map<string, MarketplaceCatalogEntry>(
    catalog.status === 'ready' ? catalog.rows.map((entry) => [entry.id, entry]) : [],
  );
  const mcpByPlugin = new Map<string, ExtensionMcpRow[]>();
  if (mcp.status === 'ready') {
    for (const row of mcp.rows) {
      if (!row.pluginId) continue;
      const list = mcpByPlugin.get(row.pluginId);
      if (list) list.push(row);
      else mcpByPlugin.set(row.pluginId, [row]);
    }
  }

  const coveredPluginIds = new Set<string>();
  const candidates =
    plugins.status === 'ready'
      ? plugins.rows.flatMap((plugin) => {
          if (!isReferablePlugin(plugin)) return [];
          const entry = catalogById.get(plugin.id);
          const title = oneLine(
            entry
              ? pickMarketplaceText(entry.title, language)
              : plugin.displayName || plugin.name || plugin.id,
          );
          if (!accepts({ kind: 'plugin', pluginId: plugin.id, name: title })) return [];
          coveredPluginIds.add(plugin.id);
          const description = oneLine(
            entry ? pickMarketplaceText(entry.tagline, language) : plugin.description,
          );
          const altTitle = entry ? (isZh ? entry.title.en : entry.title.zh) : undefined;
          const summary = entry ? pickMarketplaceText(entry.summary, language) : undefined;
          const mcpRows = mcpByPlugin.get(plugin.id) ?? [];
          return [
            {
              plugin,
              entry,
              title,
              description,
              altTitle: altTitle && altTitle !== title ? altTitle : undefined,
              summary: summary && summary !== description ? summary : undefined,
              status: pluginStatus(plugin, entry, mcpRows, t),
              disabled: !plugin.enabled || plugin.needsConfig,
            },
          ];
        })
      : [];

  const options = rankByQuery(candidates, query, (item) => ({
    title: item.title,
    description: item.description,
    id: item.plugin.id,
    altTitle: item.altTitle,
    summary: item.summary,
  })).map(({ item, match }): QuickOption => ({
    value: `plugin:${item.plugin.id}`,
    score: match?.score,
    ranges: match
      ? { title: match.ranges.title, description: match.ranges.description }
      : undefined,
    icon: item.entry ? (
      <MarketplaceBrand
        icon={item.entry.icon}
        category={item.entry.category}
        name={item.title}
        size="xs"
      />
    ) : (
      <Blocks />
    ),
    title: item.title,
    description: item.description || undefined,
    status: item.status,
    disabled: item.disabled,
    select: () =>
      editor.insertChips([{ kind: 'plugin', pluginId: item.plugin.id, name: item.title }]),
  }));

  return {
    group: {
      id: 'plugins',
      heading: t('quickPanel.groups.plugins'),
      icon: <Blocks />,
      options,
    },
    coveredPluginIds,
    loading: plugins.status === 'loading',
  };
}
