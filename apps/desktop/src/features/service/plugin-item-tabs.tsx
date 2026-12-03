import { useState, type ComponentProps, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginItemKind } from '@atd/agent-contracts';
import { Tabs, TabsContent, TabsTrigger } from '@atd/ui/components/tabs';
import { TabStrip } from '../../components/tab-strip';
import { useMemorySnapshot } from '../memory/use-memory-snapshot';
import { pluginCategoryTabs, type PluginCategory, type PluginKindEntry } from './plugin-categories';
import { PluginItemGroups } from './plugin-item-groups';
import { PluginMemoryGroup } from './plugin-memory-group';
import type { PluginPresetRow } from './plugin-preset-rows';
import { PluginPresetsGroup } from './plugin-presets';

type PluginTab = PluginCategory | 'settings';

type GroupProps = Omit<ComponentProps<typeof PluginItemGroups>, 'only' | 'titlePrefix'>;

/** A kind's heading inside a category tab: its name and, once known, its count. */
function PluginKindHeading({ label, count }: { label: string; count: number | null }) {
  return (
    <h3 className="flex min-w-0 items-center gap-1.5 pt-1 text-xs font-medium">
      {label}
      {count === null ? null : (
        <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
      )}
    </h3>
  );
}

/**
 * What one plugin contributes, in one tab per category it has items in: Agent (skills, subagents,
 * commands, MCP servers, tools, hooks, instructions, rules, Personal's memory and the model
 * presets), Interface (views, surfaces, themes, menu bar items) and Automation (automations and
 * triggers), then Settings when it has them. A category tab names the category and counts its
 * items (Memory counts saved memories once they are read; until then the tab shows no count);
 * inside it, each kind it holds is a group under the kind's name and count. Every item keeps its
 * own switch; kinds with a page of their own open it.
 * The first tab opens by default, or Settings when the page opens on them; when the open category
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
  /** The plugin is Personal and holds the memory item: its Agent tab lists the memories. */
  memory: boolean;
  /** The plugin's model presets, shown read-only in its Agent tab. */
  presets: readonly PluginPresetRow[];
  /** The Settings tab's content, when the plugin has settings. */
  settings: ReactNode;
  /** Opens on the Settings tab (More › Configure). */
  openSettings: boolean;
}) {
  const { t } = useTranslation('settings');
  const { t: tPlugins } = useTranslation('plugins');
  const { items, detailItems } = groups;
  // Only Personal reads its memories; other plugins have no memory.
  const { snapshot } = useMemorySnapshot(memory);
  const listed = (count: number) => (count > 0 ? count : undefined);
  const countOf = (kind: PluginItemKind): PluginKindEntry['count'] | undefined => {
    if (kind === 'command') return listed(items.commands.length);
    if (kind === 'skill') return listed(items.skills.length);
    if (kind === 'agent') return listed(items.agents.length);
    if (kind === 'mcp') return listed(items.mcp.length);
    if (kind === 'memory') return memory ? (snapshot?.units.length ?? null) : undefined;
    if (kind === 'preset') return listed(presets.length);
    return listed((detailItems ?? []).filter((item) => item.kind === kind).length);
  };
  const categories = pluginCategoryTabs(countOf);
  const tabs: PluginTab[] = [
    ...categories.map(({ category }) => category),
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
        {categories.map(({ category, total }) => (
          <TabsTrigger key={category} value={category} className="flex-none px-2.5">
            {t(`extensions.plugins.categories.${category}`)}
            {total === null ? null : (
              <span className="text-muted-foreground tabular-nums">{total}</span>
            )}
          </TabsTrigger>
        ))}
        {settings ? (
          <TabsTrigger value="settings" className="flex-none px-2.5">
            {tPlugins('settings.tab')}
          </TabsTrigger>
        ) : null}
      </TabStrip>
      {categories.map(({ category, kinds }) => (
        <TabsContent
          key={category}
          value={category}
          className="flex min-w-0 flex-col gap-4 pt-2 data-[state=inactive]:hidden"
        >
          {kinds.map(({ kind, count }) => (
            <div key={kind} className="flex min-w-0 flex-col gap-1">
              <PluginKindHeading label={kindLabel(kind)} count={count} />
              {kindGroup(kind)}
            </div>
          ))}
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
