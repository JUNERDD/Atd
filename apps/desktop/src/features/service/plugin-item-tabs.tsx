import { useState, type ComponentProps, type ReactNode } from 'react';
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
import { PluginDevelopmentCard } from './plugin-development-card';
import { PluginItemGroups } from './plugin-item-groups';
import { PluginMemoryGroup } from './plugin-memory-group';
import { PluginPermissionsSection } from './plugin-permissions-section';
import { PLAIN_KINDS } from './plugin-plain-kinds';
import type { PluginPresetRow } from './plugin-preset-rows';
import { PluginPresetsGroup } from './plugin-presets';
import { PluginRuntimeBlock } from './plugin-runtime-block';
import { PluginSettingsTab } from './plugin-settings-tab';
import { usePluginPermissions } from './use-plugin-consents';
import type { PluginResult } from './use-plugin-mutations';

type PluginTab = PluginItemKind | 'access' | 'settings';

type GroupProps = Omit<ComponentProps<typeof PluginItemGroups>, 'only' | 'titlePrefix'>;

/**
 * The kind tabs in page order: the kinds with a page of their own as search lists them, Personal's
 * memory, the presets, then the plain kinds (tools, hooks, views…). The plain kinds are every kind
 * left, so a new kind cannot go without a tab.
 */
const KIND_TABS: readonly PluginItemKind[] = [
  'command',
  'skill',
  'agent',
  'mcp',
  'memory',
  'preset',
  ...PLAIN_KINDS,
];

/**
 * What one plugin contributes, one underline tab per kind it holds: Commands, Skills, Subagents,
 * MCP servers, Memory for Personal, Presets, the plain kinds (tools, hooks, instructions, rules,
 * views, surfaces, themes, menu bar items, automations, triggers), consolidated Runtime &
 * permissions when present, then Settings when it has them. Each kind's tab names its kind and
 * count (Memory's counts saved memories once they are read; until then the tab shows no count), so
 * its group drops its own title. Every item keeps its own switch; kinds with a page of their own
 * open it.
 * The first tab opens by default, or Settings when the page opens on them; when the open kind
 * empties (its last item left the plugin), the first remaining one shows instead. Settings stay
 * mounted while another tab shows, so their unsaved edits survive a look elsewhere.
 */
export function PluginItemTabs({
  memory,
  presets,
  access = null,
  settings,
  openSettings,
  ...groups
}: GroupProps & {
  /** The plugin is Personal and holds the memory item: it gets the Memory tab. */
  memory: boolean;
  /** The plugin's model presets, shown read-only in their own tab. */
  presets: readonly PluginPresetRow[];
  /** Consolidated Runtime, Development, and Permissions tab placed right before Settings. */
  access?: { label: string; content: ReactNode } | null | undefined;
  /** The Settings tab's content, when the plugin has settings. */
  settings: ReactNode;
  /** Opens on the Settings tab (More › Configure). */
  openSettings: boolean;
}) {
  const { t } = useTranslation('settings');
  const { t: tPlugins } = useTranslation('plugins');
  const { items, detailItems } = groups;
  // Only Personal reads its memories; other plugins have no Memory tab.
  const { snapshot } = useMemorySnapshot(memory);
  const listed = (count: number) => (count > 0 ? count : undefined);
  /** How many items of a kind the plugin holds: undefined for none, null while still being read. */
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
  const kindGroup = (kind: PluginItemKind) =>
    kind === 'memory' ? (
      <PluginMemoryGroup snapshot={snapshot} showTitle={false} />
    ) : kind === 'preset' ? (
      <PluginPresetsGroup title={kindLabel(kind)} rows={presets} />
    ) : (
      <PluginItemGroups {...groups} only={kind} />
    );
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
        {kinds.map(({ kind, count }) => (
          <TabsTrigger key={kind} value={kind} className="flex-none">
            {kindLabel(kind)}
            {count === null ? null : (
              <span className="text-muted-foreground tabular-nums">{count}</span>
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
      {kinds.map(({ kind }) => (
        <TabsContent key={kind} value={kind} className="data-[state=inactive]:hidden">
          {kindGroup(kind)}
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
  presets,
  hasSettings,
  openSettings,
  configure,
  onReplace,
  ...groups
}: Omit<GroupProps, 'plugin' | 'detailItems' | 'connected'> & {
  plugin: PluginSummary;
  detail: PluginDetail;
  name: string;
  connected: boolean;
  pluginBusy: boolean;
  presets: readonly PluginPresetRow[];
  hasSettings: boolean;
  openSettings: boolean;
  configure: (
    id: string,
    values: PluginConfigRequest['values'],
  ) => Promise<PluginResult<PluginDetail>>;
  onReplace: (detail: PluginDetail) => void;
}) {
  const { t } = useTranslation('settings');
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
          <div className="flex flex-col gap-5">
            {plugin.runtime ? (
              <PluginRuntimeBlock
                plugin={plugin}
                name={name}
                connected={connected}
                locked={pluginBusy}
              />
            ) : null}
            {detail.development ? (
              <PluginDevelopmentCard
                plugin={plugin}
                development={detail.development}
                connected={connected}
                locked={pluginBusy}
              />
            ) : null}
            {hasPermissionsSection ? (
              <PluginPermissionsSection pluginId={plugin.id} connected={connected} />
            ) : null}
          </div>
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
        access={accessTab}
        openSettings={openSettings}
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
      {!hasItems && !accessTab && !hasSettings ? (
        <ExtensionDetailStatus text={t('extensions.plugins.page.noItems')} />
      ) : null}
    </>
  );
}
