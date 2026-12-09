import { useTranslation } from 'react-i18next';
import type {
  MarketplaceCatalogEntry,
  PluginDetail,
  PluginInstallPreview,
  PluginSummary,
} from '@atd/agent-contracts';
import type { ExtensionMcpTransport } from './extension-detail-rows';
import type { DetailField } from './extension-detail-fields';
import { fetchableSource, pluginSourceBadge, pluginSourceText } from './plugin-rows';
import { usePluginLabels } from './use-plugin-labels';

function detailField(label: string, value: string | null | undefined, mono = false) {
  return value ? ({ label, value, ...(mono ? { mono: true } : {}) } satisfies DetailField) : null;
}

const SETUP_METHOD_KEYS = {
  instant: 'connect.preinstall.methodInstant',
  oauth: 'connect.preinstall.methodOauth',
  form: 'connect.preinstall.methodForm',
  local: 'connect.preinstall.methodLocal',
} as const satisfies Record<MarketplaceCatalogEntry['setupKind'], string>;

const TRANSPORT_LABELS: Record<ExtensionMcpTransport, string> = {
  stdio: 'Stdio',
  'streamable-http': 'Streamable HTTP',
  sse: 'SSE',
};

/**
 * Quiet summary line (`sourceLabel · license · Installed <date>`) paired with full technical
 * details (including connection method) for the borderless bottom footer of `ExtensionPluginPage`.
 */
export function usePluginMetadataSummary(
  plugin: PluginSummary | null,
  detail: PluginDetail | null,
  catalogEntry: MarketplaceCatalogEntry | null,
  preview: PluginInstallPreview | null = null,
  mcpTransport: ExtensionMcpTransport | null = null,
): { summaryParts: string[]; fields: DetailField[] } {
  const { t, i18n } = useTranslation('settings');
  const { t: tPlugins } = useTranslation('plugins');
  const labels = usePluginLabels();
  if (!plugin && !catalogEntry && !preview) return { summaryParts: [], fields: [] };

  const badge = plugin ? pluginSourceBadge(plugin) : null;
  const catalogId = plugin
    ? null
    : (catalogEntry?.id ?? (preview?.source.kind === 'catalog' ? preview.source.id : null));
  // An agent-built plugin's source is a task, not text to fetch again; its label says so.
  const fetchable = plugin?.source
    ? fetchableSource(plugin.source)
    : catalogId
      ? ({ kind: 'catalog', id: catalogId } as const)
      : null;
  const sourceLabel = badge ? labels.source(badge) : catalogId ? labels.source('catalog') : null;
  const installedAt = plugin?.installedAt ? new Date(plugin.installedAt) : null;
  const validDate = installedAt && !Number.isNaN(installedAt.getTime()) ? installedAt : null;
  const license = plugin ? plugin.license : preview?.plugin.manifest.license;
  const format = plugin ? plugin.format : preview?.plugin.format;

  const date = validDate?.toLocaleDateString(i18n.resolvedLanguage, { dateStyle: 'medium' });
  const summaryParts = [
    sourceLabel,
    license,
    date ? t('extensions.plugins.page.installedOn', { date }) : null,
  ].filter((part): part is string => Boolean(part));

  const connectionMethod = catalogEntry
    ? tPlugins(SETUP_METHOD_KEYS[catalogEntry.setupKind])
    : mcpTransport
      ? TRANSPORT_LABELS[mcpTransport]
      : null;
  const resolved = plugin ? detail?.resolved : preview?.resolved;
  const fields = [
    detailField(
      t('extensions.plugins.page.source'),
      fetchable ? pluginSourceText(fetchable) : sourceLabel,
      Boolean(fetchable),
    ),
    detailField(
      t('extensions.plugins.page.version'),
      plugin ? plugin.version : (preview?.plugin.manifest.version ?? catalogEntry?.version),
    ),
    detailField(
      t('extensions.plugins.page.format'),
      format ? t(`extensions.plugins.format.${format}`) : null,
    ),
    detailField(t('extensions.plugins.page.connectionMethod'), connectionMethod),
    detailField(t('extensions.plugins.page.revision'), plugin?.revision, true),
    detailField(t('extensions.plugins.page.pinned'), resolved?.commit ?? resolved?.version, true),
    detailField(t('extensions.plugins.page.license'), license),
    detailField(
      t('extensions.plugins.page.installedAt'),
      validDate?.toLocaleString(i18n.resolvedLanguage),
    ),
  ].filter((field) => field !== null);
  return { summaryParts, fields };
}
