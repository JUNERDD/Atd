import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { MarketplaceCatalogEntry, PluginDetail, PluginSummary } from '@atd/agent-contracts';
import { settingsSurfaceOf } from '../plugins/surfaces/settings-surface';
import {
  buildCatalogMap,
  resolveCatalogEntryForPlugin,
  resolvePluginAttention,
  type ExtensionAttentionCode,
} from './extension-filter-model';
import type { ExtensionMcpRow } from './extension-rows';
import type { ConnectStep } from './plugin-connect-ops';
import { isSignedOutRequiredOAuthRow } from './plugin-connect-session';
import { isPlainKind } from './plugin-plain-kinds';
import { presetRows, type PluginPresetRow } from './plugin-preset-rows';
import { pluginKindRows } from './plugin-rows';
import { useExtensionMatches, type ExtensionItemMatches } from './use-extension-matches';
import type { Extensions } from './use-extensions';
import { pickMarketplaceText, useMarketplaceCatalog } from './use-marketplace-catalog';
import { useMcpConfig } from './use-mcp-config';
import { usePluginDetail } from './use-plugin-detail';
import { usePluginLabels } from './use-plugin-labels';
import { useColdStartMcpProbe } from './use-service-mcp';

export type PluginInlineStatusTone = 'green' | 'amber' | 'blue' | 'red' | 'muted';

export interface PluginInlineStatus {
  tone: PluginInlineStatusTone;
  label: string;
}

type InlineAttentionCode = Exclude<ExtensionAttentionCode, 'unmigrated' | 'incompatible'>;

const ATTENTION_STATUS_KEY = {
  review: 'extensions.plugins.attention.reviewLabel',
  config: 'extensions.plugins.attention.configLabel',
  auth: 'extensions.plugins.attention.authLabel',
  approval: 'extensions.plugins.attention.approvalLabel',
} as const satisfies Record<InlineAttentionCode, string>;

/** Maps a plugin's command items against the live command snapshot for `PluginItemTabs`. */
export function pluginCommandRows(
  pluginId: string,
  detail: PluginDetail | null,
  commands: Extensions['commands'],
) {
  return (detail?.items ?? [])
    .filter((item) => item.kind === 'command')
    .map((item) => {
      const known = commands.find(
        (command) =>
          command.pluginId === pluginId && (command.id === item.name || command.name === item.name),
      );
      return {
        pluginId,
        itemName: item.name,
        id: known?.id ?? null,
        name: known?.name ?? item.title ?? item.localName,
        description: known?.description ?? item.description,
        enabled: item.itemEnabled,
        templateId: known?.templateId ?? null,
      };
    });
}

/** Returns the first valid `https://` URL among candidates for external docs links. */
export function resolveSafeHomepageUrl(
  ...candidates: readonly (string | undefined)[]
): string | undefined {
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    try {
      const url = new URL(trimmed);
      if (url.protocol === 'https:') return url.toString();
    } catch {
      // Ignore malformed URLs from plugin manifests.
    }
  }
  return undefined;
}

/**
 * Whether an installed plugin contributes only a single MCP server (no commands, skills, subagents,
 * presets, plain kinds, runtime, development mode, app wrapper, userConfig, or custom settings
 * surface), so its `MCP 1` tab renders the 2-row connection + server group with inline auth and
 * credential actions.
 */
export function isSingleMcpPlugin(
  plugin: PluginSummary,
  detail: PluginDetail,
  items: ExtensionItemMatches,
  presets: readonly PluginPresetRow[],
  hasSettingsSurface: boolean,
): boolean {
  return (
    plugin.origin === 'installed' &&
    !plugin.app &&
    !plugin.runtime &&
    !detail.development &&
    items.mcp.length === 1 &&
    items.commands.length === 0 &&
    items.skills.length === 0 &&
    items.agents.length === 0 &&
    presets.length === 0 &&
    !detail.items.some((item) => item.kind === 'memory' || isPlainKind(item.kind)) &&
    detail.userConfig.length === 0 &&
    !hasSettingsSurface
  );
}

/** Resolves the header's inline status dot + text for installed plugins and disabled host plugins. */
export function resolvePluginInlineStatus({
  plugin,
  detail = null,
  catalogEntry,
  mcpRows,
  connectStep,
  loggedOutIds,
  disconnectedLabel,
  t,
}: {
  plugin: PluginSummary | null;
  detail?: PluginDetail | null | undefined;
  catalogEntry: MarketplaceCatalogEntry | null;
  mcpRows: readonly ExtensionMcpRow[];
  connectStep: ConnectStep | null;
  loggedOutIds?: ReadonlySet<string> | undefined;
  disconnectedLabel?: string | undefined;
  t: TFunction<'settings'>;
}): PluginInlineStatus | null {
  if (!plugin) return null;
  if (plugin.origin !== 'installed') {
    return plugin.enabled
      ? null
      : { tone: 'muted', label: t('extensions.plugins.page.statusDisabled') };
  }
  const attention = resolvePluginAttention(plugin, catalogEntry ?? undefined, mcpRows);
  if (attention?.code === 'incompatible') {
    return { tone: 'red', label: t('extensions.plugins.attention.incompatibleLabel') };
  }
  if (!plugin.enabled) return { tone: 'muted', label: t('extensions.plugins.page.statusDisabled') };
  if (connectStep === 'browser' || connectStep === 'tenantBrowser') {
    return { tone: 'blue', label: t('extensions.plugins.page.statusWaitingAuth') };
  }
  const allPluginMcpRows = mcpRows.filter((row) => row.pluginId === plugin.id);
  const enabledMcpRows = allPluginMcpRows.filter((row) => !row.disabled);
  const hasNonMcpCounts = Object.entries(plugin.counts).some(
    ([kind, count]) => kind !== 'mcp' && count > 0,
  );
  const hasActiveNonMcp =
    Boolean(plugin.runtime) ||
    (detail && detail.items.length > 0
      ? detail.items.some((item) => item.kind !== 'mcp' && item.itemEnabled)
      : hasNonMcpCounts);
  if (
    plugin.counts.mcp > 0 &&
    allPluginMcpRows.length > 0 &&
    enabledMcpRows.length === 0 &&
    !hasActiveNonMcp
  ) {
    return { tone: 'muted', label: t('extensions.plugins.page.statusDisabled') };
  }
  if (enabledMcpRows.some((row) => row.state === 'connecting')) {
    return { tone: 'blue', label: t('extensions.plugins.page.statusConnecting') };
  }
  if (attention && attention.code !== 'unmigrated') {
    return { tone: 'amber', label: t(ATTENTION_STATUS_KEY[attention.code]) };
  }
  if (enabledMcpRows.some((row) => row.state === 'error')) {
    return { tone: 'red', label: t('extensions.plugins.page.statusError') };
  }
  const needsAuthStep =
    connectStep === 'retry' || connectStep === 'account' || connectStep === 'tenantLogin';
  const signedOutOAuth = enabledMcpRows.some(
    (row) =>
      row.state === 'disconnected' &&
      isSignedOutRequiredOAuthRow(detail, catalogEntry, row, loggedOutIds),
  );
  if (signedOutOAuth || (needsAuthStep && enabledMcpRows.every((row) => row.state !== 'ready'))) {
    return { tone: 'amber', label: t('extensions.plugins.attention.authLabel') };
  }
  if (
    plugin.counts.mcp > 0 &&
    enabledMcpRows.length > 0 &&
    enabledMcpRows.every((row) => row.state === 'disconnected') &&
    enabledMcpRows.some((row) => loggedOutIds?.has(row.serverId))
  ) {
    return {
      tone: 'muted',
      label: disconnectedLabel ?? t('extensions.plugins.page.statusDisabled'),
    };
  }
  const hasReadyMcp = enabledMcpRows.some((row) => row.state === 'ready');
  return {
    tone: 'green',
    label: t(
      hasReadyMcp
        ? 'extensions.plugins.page.statusConnected'
        : 'extensions.plugins.page.statusEnabled',
    ),
  };
}

/** Loads and derives plugin detail, catalog match, contributed rows, and single-MCP context. */
export function usePluginPageState(
  pluginId: string,
  extensions: Extensions,
  addedInVisit: boolean,
  loggedOutIds?: ReadonlySet<string>,
) {
  const { t, i18n } = useTranslation('settings');
  const language = i18n.resolvedLanguage ?? i18n.language;
  const labels = usePluginLabels();
  const catalog = useMarketplaceCatalog();
  const catalogById = useMemo(() => buildCatalogMap(catalog.plugins), [catalog.plugins]);
  const listed = extensions.plugins.plugins?.find((item) => item.id === pluginId);
  const knownUninstalled =
    extensions.plugins.plugins !== null && listed === undefined && !addedInVisit;
  const detailQuery = usePluginDetail(pluginId, !knownUninstalled);
  const loadedDetail =
    detailQuery.loaded && 'detail' in detailQuery.loaded ? detailQuery.loaded.detail : null;
  const detail = knownUninstalled ? null : loadedDetail;
  const plugin = detail
    ? { ...detail.plugin, enabled: listed?.enabled ?? detail.plugin.enabled }
    : (listed ?? null);
  const catalogEntry = plugin
    ? (resolveCatalogEntryForPlugin(plugin, catalogById) ?? null)
    : (catalogById.get(pluginId) ?? null);
  const mcpList = extensions.mcp.mcp?.servers;
  const mcpServers = mcpList ?? [];
  useColdStartMcpProbe({
    connected: extensions.connected,
    plugin,
    detail,
    catalogEntry,
    mcpServers: mcpList,
    loggedOutIds,
  });
  const items = useExtensionMatches('', {
    ...pluginKindRows(detail?.items ?? [], plugin?.origin ?? 'host', {
      skills: extensions.skills.skills?.skills ?? [],
      agents: extensions.agents.agents?.agents ?? [],
      mcp: mcpServers,
    }),
    commands: pluginCommandRows(pluginId, detail, extensions.commands),
  });
  const presets = detail ? presetRows(detail) : [];
  const hasSettingsSurface = detail ? Boolean(settingsSurfaceOf(detail)) : false;
  const singleRow =
    plugin && detail && isSingleMcpPlugin(plugin, detail, items, presets, hasSettingsSurface)
      ? (items.mcp[0]?.row ?? null)
      : null;
  const { loaded: mcpLoaded } = useMcpConfig(
    singleRow && !singleRow.readOnly ? singleRow.serverId : null,
    Boolean(singleRow),
  );
  const singleMcp = singleRow
    ? {
        row: singleRow,
        config: mcpLoaded && 'config' in mcpLoaded ? mcpLoaded.config : null,
        item: detail?.items.find((i) => i.kind === 'mcp' && i.name === singleRow.serverId) ?? null,
      }
    : null;
  return {
    ...detailQuery,
    language,
    knownUninstalled,
    detail,
    plugin,
    catalogEntry,
    mcpServers,
    items,
    presets,
    hasSettingsSurface,
    singleMcp,
    name: plugin
      ? labels.name(plugin)
      : catalogEntry
        ? pickMarketplaceText(catalogEntry.title, language)
        : pluginId,
    description: plugin
      ? labels.description(plugin) || t('extensions.detailNoDescription')
      : catalogEntry
        ? pickMarketplaceText(catalogEntry.tagline, language)
        : undefined,
  };
}
