import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  PluginConfigRequest,
  PluginDetail,
  PluginItemKind,
  PluginSummary,
} from '@atd/agent-contracts';
import { Tabs, TabsContent, TabsTrigger } from '@atd/ui/components/tabs';
import { TabStrip } from '../../components/tab-strip';
import { useMemorySnapshot } from '../memory/use-memory-snapshot';
import { ExtensionDetailStatus } from './extension-detail-fields';
import { PluginAccessTab } from './plugin-access-tab';
import { PluginDetailPresentation } from './plugin-detail-presentation';
import { PLAIN_KINDS } from './plugin-plain-kinds';
import type { PluginPresetRow } from './plugin-preset-rows';
import { PluginSettingsTab } from './plugin-settings-tab';
import { PluginTabKindPanel, type PluginTabGroupProps } from './plugin-tab-kind-panel';
import { usePluginPermissions } from './use-plugin-consents';
import { usePluginLabels } from './use-plugin-labels';
import type { PluginResult } from './use-plugin-mutations';

type PluginTab = PluginItemKind | 'overview' | 'access' | 'settings';

/**
 * Scheme A tab order: Skills first, then Commands, Subagents, MCP, Personal's Memory, Presets,
 * then the plain kinds (tools, hooks, views…). Every remaining kind lives in `PLAIN_KINDS` so no
 * newly added kind can go without a tab.
 */
const KIND_TABS: readonly PluginItemKind[] = [
  'skill',
  'command',
  'agent',
  'mcp',
  'memory',
  'preset',
  ...PLAIN_KINDS,
];

/**
 * What one plugin contributes, one underline tab per kind it holds: Skills, Commands, Subagents,
 * MCP, Memory for Personal, Presets, the plain kinds, consolidated Runtime & permissions when
 * present, then Settings when it has them. Renders Scheme A hairline `.plugin-flow-group` lists
 * with aligned flush-right switches and inline Duplicate to Personal on read-only skills/agents.
 */
export function PluginItemTabs({
  memory,
  presets,
  overview,
  access = null,
  settings,
  openSettings,
  duplicating = false,
  onDuplicate,
  ...groups
}: PluginTabGroupProps & {
  /** The plugin is Personal and holds the memory item: it gets the Memory tab. */
  memory: boolean;
  /** The plugin's model presets, shown read-only in their own tab. */
  presets: readonly PluginPresetRow[];
  overview?: ReactNode;
  /** Consolidated Runtime, Development, and Permissions tab placed right before Settings. */
  access?: { label: string; content: ReactNode } | null | undefined;
  /** The Settings tab's content, when the plugin has settings. */
  settings: ReactNode;
  /** Opens on the Settings tab (More › Configure). */
  openSettings: boolean;
  /** Whether a Duplicate to Personal write is in flight. */
  duplicating?: boolean | undefined;
  /** Duplicates a read-only plugin skill or subagent into Personal. */
  onDuplicate?: ((kind: 'skill' | 'agent', name: string) => void) | undefined;
}) {
  const { t } = useTranslation('settings');
  const { t: tPlugins } = useTranslation('plugins');
  const labels = usePluginLabels();
  const { plugin, items, detailItems } = groups;
  // Only Personal reads its memories; other plugins have no Memory tab.
  const { snapshot } = useMemorySnapshot(memory);
  const pluginName = labels.name(plugin);
  const listed = (count: number) => (count > 0 ? count : undefined);
  const countOf = (kind: PluginItemKind): number | null | undefined => {
    if (kind === 'command') return listed(items.commands.length);
    if (kind === 'skill') return listed(items.skills.length);
    if (kind === 'agent') return listed(items.agents.length);
    if (kind === 'mcp') return listed(items.mcp.length);
    if (kind === 'memory') return memory ? (snapshot?.units.length ?? null) : undefined;
    if (kind === 'preset') return listed(presets.length);
    return listed((detailItems ?? []).filter((item) => item.kind === kind).length);
  };
  const kinds = KIND_TABS.flatMap((kind) => {
    const count = countOf(kind);
    return count === undefined ? [] : [{ kind, count }];
  });
  const tabs: PluginTab[] = [
    ...(overview ? ['overview' as const] : []),
    ...kinds.map(({ kind }) => kind),
    ...(access ? ['access' as const] : []),
    ...(settings ? ['settings' as const] : []),
  ];
  const [chosen, setChosen] = useState<PluginTab | null>(openSettings ? 'settings' : null);
  const first = tabs[0];
  if (!first) return null;
  const active = chosen && tabs.includes(chosen) ? chosen : first;
  const kindLabel = (kind: PluginItemKind) =>
    kind === 'preset' ? tPlugins('presets.tab') : t(`extensions.plugins.kinds.${kind}`);

  return (
    <Tabs
      className="gap-3"
      value={active}
      onValueChange={(value) => {
        const tab = tabs.find((candidate) => candidate === value);
        if (tab) setChosen(tab);
      }}
    >
      <TabStrip label={t('extensions.plugins.page.kindsLabel')} variant="line">
        {overview ? (
          <TabsTrigger value="overview" className="flex-none">
            {tPlugins('detail.overview')}
          </TabsTrigger>
        ) : null}
        {kinds.map(({ kind, count }) => (
          <TabsTrigger key={kind} value={kind} className="flex-none">
            {kindLabel(kind)}
            {count === null ? null : (
              <span className="text-xs tabular-nums opacity-55">{count}</span>
            )}
          </TabsTrigger>
        ))}
        {access ? (
          <TabsTrigger value="access" className="flex-none">
            {access.label}
          </TabsTrigger>
        ) : null}
        {settings ? (
          <TabsTrigger value="settings" className="flex-none">
            {tPlugins('settings.tab')}
          </TabsTrigger>
        ) : null}
      </TabStrip>
      {overview ? <TabsContent value="overview">{overview}</TabsContent> : null}
      {kinds.map(({ kind }) => (
        <TabsContent key={kind} value={kind} className="data-[state=inactive]:hidden">
          <PluginTabKindPanel
            kind={kind}
            title={kindLabel(kind)}
            pluginName={pluginName}
            snapshot={snapshot}
            presets={presets}
            duplicating={duplicating}
            onDuplicate={onDuplicate}
            groups={groups}
          />
        </TabsContent>
      ))}
      {access ? (
        <TabsContent value="access" className="data-[state=inactive]:hidden">
          {access.content}
        </TabsContent>
      ) : null}
      {settings ? (
        <TabsContent value="settings" forceMount className="data-[state=inactive]:hidden">
          {settings}
        </TabsContent>
      ) : null}
    </Tabs>
  );
}

/**
 * Multi-capability body for `ExtensionPluginPage`: consolidates runtime, local development, and
 * capability permissions into one underline tab beside contributed kinds and Settings, falling
 * back to the empty-state status when a plugin declares nothing usable.
 */
export function PluginCapabilitiesTabs({
  plugin,
  detail,
  name,
  connected,
  pluginBusy,
  duplicating = false,
  presets,
  hasSettings,
  openSettings,
  configure,
  onReplace,
  onDuplicate,
  ...groups
}: Omit<PluginTabGroupProps, 'plugin' | 'detailItems' | 'connected'> & {
  plugin: PluginSummary;
  detail: PluginDetail;
  name: string;
  connected: boolean;
  pluginBusy: boolean;
  duplicating?: boolean | undefined;
  presets: readonly PluginPresetRow[];
  hasSettings: boolean;
  openSettings: boolean;
  configure: (
    id: string,
    values: PluginConfigRequest['values'],
  ) => Promise<PluginResult<PluginDetail>>;
  onReplace: (detail: PluginDetail) => void;
  onDuplicate?: ((kind: 'skill' | 'agent', name: string) => void) | undefined;
}) {
  const { t, i18n } = useTranslation('settings');
  const presentation = detail.presentation;
  const overview = presentation ? (
    <PluginDetailPresentation
      presentation={presentation}
      language={i18n.resolvedLanguage ?? i18n.language}
    />
  ) : null;
  const installed = plugin.origin === 'installed';
  const permissions = usePluginPermissions(plugin.id, connected && installed);
  const hasRuntimeSection = Boolean(plugin.runtime) || Boolean(detail.development);
  const hasPermissionsSection =
    installed &&
    ((permissions.failed && !permissions.overview) ||
      (permissions.overview?.groups.some((group) =>
        group.entries.some((entry) => entry.kind !== 'resident'),
      ) ??
        false));
  const accessLabel =
    hasRuntimeSection && hasPermissionsSection
      ? t('extensions.plugins.page.accessTab')
      : hasPermissionsSection
        ? t('extensions.plugins.page.permissionsTab')
        : hasRuntimeSection
          ? t('extensions.plugins.page.runtimeTab')
          : null;
  const accessTab = accessLabel
    ? {
        label: accessLabel,
        content: (
          <PluginAccessTab
            plugin={plugin}
            development={detail.development}
            name={name}
            connected={connected}
            locked={pluginBusy}
            hasPermissions={hasPermissionsSection}
          />
        ),
      }
    : null;
  const memory = detail.items.some((item) => item.kind === 'memory');
  const hasItems = Object.values(plugin.counts).some((count) => count > 0);

  return (
    <>
      <PluginItemTabs
        {...groups}
        plugin={plugin}
        connected={connected}
        detailItems={detail.items}
        memory={memory}
        presets={presets}
        overview={overview}
        access={accessTab}
        openSettings={openSettings}
        duplicating={duplicating}
        onDuplicate={onDuplicate}
        settings={
          hasSettings ? (
            <PluginSettingsTab
              detail={detail}
              connected={connected}
              pending={pluginBusy}
              focus={openSettings}
              configure={configure}
              onReplace={onReplace}
            />
          ) : null
        }
      />
      {!hasItems && !accessTab && !hasSettings && !overview ? (
        <ExtensionDetailStatus text={t('extensions.plugins.page.noItems')} />
      ) : null}
    </>
  );
}
