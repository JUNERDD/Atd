import { useState, type ComponentProps, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginItemKind } from '@atd/agent-contracts';
import { Tabs, TabsContent, TabsTrigger } from '@atd/ui/components/tabs';
import { TabStrip } from '../../components/tab-strip';
import { useMemorySnapshot } from '../memory/use-memory-snapshot';
import { PluginItemGroups } from './plugin-item-groups';
import { PluginMemoryGroup } from './plugin-memory-group';
import { PLAIN_KINDS } from './plugin-plain-kinds';
import type { PluginPresetRow } from './plugin-preset-rows';
import { PluginPresetsGroup } from './plugin-presets';

type PluginTab = PluginItemKind | 'settings';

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
 * What one plugin contributes, one tab per kind it holds: Commands, Skills, Subagents, MCP servers,
 * Memory for Personal, Presets, the plain kinds (tools, hooks, instructions, rules, views,
 * surfaces, themes, menu bar items, automations, triggers), then Settings when it has them. Each
 * kind's tab names its kind and count (Memory's counts saved memories once they are read; until
 * then the tab shows no count), so its group drops its own title. Every item keeps its own switch;
 * kinds with a page of their own open it.
 * The first tab opens by default, or Settings when the page opens on them; when the open kind
 * empties (its last item left the plugin), the first remaining one shows instead. Settings stay
 * mounted while another tab shows, so their unsaved edits survive a look elsewhere.
 */
export function PluginItemTabs({
  memory,
  presets,
  settings,
  openSettings,
  ...groups
}: GroupProps & {
  /** The plugin is Personal and holds the memory item: it gets the Memory tab. */
  memory: boolean;
  /** The plugin's model presets, shown read-only in their own tab. */
  presets: readonly PluginPresetRow[];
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
      value={active}
      onValueChange={(value) => {
        const tab = tabs.find((candidate) => candidate === value);
        if (tab) setChosen(tab);
      }}
    >
      <TabStrip label={t('extensions.plugins.page.kindsLabel')}>
        {kinds.map(({ kind, count }) => (
          <TabsTrigger key={kind} value={kind} className="flex-none px-2.5">
            {kindLabel(kind)}
            {count === null ? null : (
              <span className="text-muted-foreground tabular-nums">{count}</span>
            )}
          </TabsTrigger>
        ))}
        {settings ? (
          <TabsTrigger value="settings" className="flex-none px-2.5">
            {tPlugins('settings.tab')}
          </TabsTrigger>
        ) : null}
      </TabStrip>
      {kinds.map(({ kind }) => (
        <TabsContent key={kind} value={kind} className="data-[state=inactive]:hidden">
          {kindGroup(kind)}
        </TabsContent>
      ))}
      {settings ? (
        <TabsContent value="settings" forceMount className="data-[state=inactive]:hidden">
          {settings}
        </TabsContent>
      ) : null}
    </Tabs>
  );
}
