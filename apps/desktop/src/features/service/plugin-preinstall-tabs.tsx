import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginInstallPreview } from '@atd/agent-contracts';
import { Tabs, TabsContent, TabsTrigger } from '@atd/ui/components/tabs';
import { TabStrip } from '../../components/tab-strip';
import { PLAIN_KINDS } from './plugin-plain-kinds';
import { resolveLocaleText } from './plugin-preview-cache';
import type { PluginComponentKind } from './use-plugin-labels';
import './plugin-page-flow.css';

type PreviewComponent = PluginInstallPreview['plugin']['components'][number];
type LocalesMap = Record<string, Record<string, string>> | undefined;

/** Canonical Scheme A tab order matching installed `PluginItemTabs` (excluding host-only memory). */
const PREINSTALL_TAB_ORDER: readonly PluginComponentKind[] = [
  'skill',
  'command',
  'agent',
  'mcp',
  'preset',
  ...PLAIN_KINDS,
];

function resolveOptional(locales: LocalesMap, text: string | undefined, language: string): string {
  return text ? resolveLocaleText(locales, text, language).trim() : '';
}

function mcpTransportSubtitle(
  transport: Extract<PreviewComponent, { kind: 'mcp' }>['transport'],
): string {
  if (transport.type === 'http') return transport.url;
  return [transport.command, ...transport.args].filter(Boolean).join(' ');
}

function componentRowCopy(
  item: PreviewComponent,
  locales: LocalesMap,
  language: string,
): { title: string; subtitle: string; monoTitle?: boolean } {
  switch (item.kind) {
    case 'skill':
    case 'agent':
      return { title: item.name, subtitle: item.description.trim() };
    case 'command':
      return {
        title: `/${item.name.replace(/^\/+/, '')}`,
        subtitle: item.description.trim(),
        monoTitle: true,
      };
    case 'mcp':
      return { title: item.name, subtitle: mcpTransportSubtitle(item.transport) };
    case 'tool':
      return {
        title: resolveOptional(locales, item.title, language) || item.name,
        subtitle: item.description.trim(),
      };
    case 'hook':
      return { title: item.name, subtitle: `${item.event} · ${item.mode}` };
    case 'instruction':
      return { title: item.name, subtitle: resolveOptional(locales, item.description, language) };
    case 'rule':
      return {
        title: item.name,
        subtitle:
          resolveOptional(locales, item.reason, language) || `${item.tool} · ${item.effect}`,
      };
    case 'view':
    case 'preset':
      return {
        title: resolveOptional(locales, item.title, language) || item.name,
        subtitle: resolveOptional(locales, item.description, language),
      };
    case 'surface':
      return {
        title: resolveOptional(locales, item.title, language) || item.name,
        subtitle: item.type,
      };
    case 'trigger':
      return {
        title: resolveOptional(locales, item.title, language) || item.name,
        subtitle: item.on.kind,
      };
    case 'theme':
    case 'automation':
    case 'statusItem':
      return {
        title: resolveOptional(locales, item.title, language) || item.name,
        subtitle: '',
      };
  }
}

function PreinstallComponentRow({
  item,
  pluginId,
  locales,
  language,
}: {
  item: PreviewComponent;
  pluginId?: string | undefined;
  locales: LocalesMap;
  language: string;
}) {
  const { title, subtitle, monoTitle } = componentRowCopy(item, locales, language);
  if (item.kind === 'mcp') {
    return (
      <div className="plugin-flow-row">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm font-medium text-foreground">
            <span>{title}</span>
            {pluginId ? (
              <span className="plugin-text-subtle font-mono text-xs font-normal">
                {`${pluginId}:${item.name}`}
              </span>
            ) : null}
          </div>
          {subtitle ? (
            <div className="mt-0.5 truncate text-xs text-muted-foreground">{subtitle}</div>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <div className="plugin-flow-row">
      <div className="min-w-0 flex-1">
        <div
          className={
            monoTitle
              ? 'font-mono text-sm font-medium text-foreground'
              : 'text-sm font-medium text-foreground'
          }
        >
          {title}
        </div>
        {subtitle ? <div className="mt-0.5 text-xs text-muted-foreground">{subtitle}</div> : null}
      </div>
    </div>
  );
}

export interface PluginPreinstallExtraTab {
  id: string;
  label: string;
  count?: number | undefined;
  content: ReactNode;
}

/**
 * Read-only Scheme A underline capability tabs (`Skills N | Commands N | Subagents N | MCP N ...`)
 * backed strictly by loaded `PluginInstallPreview` components so every uninstalled plugin —
 * including single-kind / single-MCP bundles — shares the same layout and mental model as
 * installed plugins. Callers may append trailing tabs such as Config or Runtime & permissions.
 */
export function PluginPreinstallTabs({
  pluginId,
  components,
  locales,
  language = 'en',
  overview,
  extraTabs = [],
}: {
  pluginId?: string | undefined;
  components: readonly PreviewComponent[];
  locales?: LocalesMap;
  language?: string | undefined;
  overview?: ReactNode;
  extraTabs?: readonly PluginPreinstallExtraTab[] | undefined;
}): ReactNode {
  const { t } = useTranslation('settings');
  const { t: tPlugins } = useTranslation('plugins');
  const groups = PREINSTALL_TAB_ORDER.flatMap((kind) => {
    const items = components.filter((item) => item.kind === kind);
    return items.length ? [{ kind, items }] : [];
  });
  const tabIds = [
    ...(overview ? ['overview'] : []),
    ...groups.map((group) => group.kind),
    ...extraTabs.map((tab) => tab.id),
  ];
  const [chosen, setChosen] = useState<string | null>(null);
  const first = tabIds[0];
  if (!first) return null;
  const active = chosen && tabIds.includes(chosen) ? chosen : first;
  const kindLabel = (kind: PluginComponentKind) =>
    kind === 'preset' ? tPlugins('presets.tab') : t(`extensions.plugins.kinds.${kind}`);

  return (
    <Tabs
      className="gap-3"
      value={active}
      onValueChange={(value) => {
        if (tabIds.includes(value)) setChosen(value);
      }}
    >
      <TabStrip label={t('extensions.plugins.page.kindsLabel')} variant="line">
        {overview ? (
          <TabsTrigger value="overview" className="flex-none">
            {tPlugins('detail.overview')}
          </TabsTrigger>
        ) : null}
        {groups.map(({ kind, items }) => (
          <TabsTrigger key={kind} value={kind} className="flex-none">
            {kindLabel(kind)}
            <span className="text-xs tabular-nums opacity-55">{items.length}</span>
          </TabsTrigger>
        ))}
        {extraTabs.map((tab) => (
          <TabsTrigger key={tab.id} value={tab.id} className="flex-none">
            {tab.label}
            {tab.count !== undefined ? (
              <span className="text-xs tabular-nums opacity-55">{tab.count}</span>
            ) : null}
          </TabsTrigger>
        ))}
      </TabStrip>
      {overview ? <TabsContent value="overview">{overview}</TabsContent> : null}
      {groups.map(({ kind, items }) => (
        <TabsContent key={kind} value={kind} className="data-[state=inactive]:hidden">
          <div className="plugin-flow-group">
            {items.map((item, index) => (
              <PreinstallComponentRow
                key={`${item.kind}:${item.name}:${index}`}
                item={item}
                pluginId={pluginId}
                locales={locales}
                language={language}
              />
            ))}
          </div>
        </TabsContent>
      ))}
      {extraTabs.map((tab) => (
        <TabsContent key={tab.id} value={tab.id} className="data-[state=inactive]:hidden">
          {tab.content}
        </TabsContent>
      ))}
    </Tabs>
  );
}
