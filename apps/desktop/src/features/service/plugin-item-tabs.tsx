import { useState, type ComponentProps, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Tabs, TabsContent, TabsTrigger } from '@atd/ui/components/tabs';
import { TabStrip } from '../../components/tab-strip';
import { PluginItemGroups, type PluginGroupKind } from './plugin-item-groups';
import { useMemorySnapshot } from '../memory/use-memory-snapshot';
import { PluginMemoryGroup } from './plugin-memory-group';
import type { PluginPresetRow } from './plugin-preset-rows';
import { PluginPresetsGroup } from './plugin-presets';

/**
 * A plugin page's tabs: the item kinds in page order, then Personal's memory, presets, and the
 * plugin's settings.
 */
type PluginKindTab = PluginGroupKind | 'memory' | 'preset' | 'settings';

type GroupProps = Omit<ComponentProps<typeof PluginItemGroups>, 'only' | 'titlePrefix'>;

/**
 * What one plugin contributes, one tab per kind it has: Commands, Skills, Subagents, MCP servers,
 * Memory for Personal, Presets, and Settings. Each kind's tab names its kind and count (Memory's
 * counts saved memories once they are read), so its group drops its own title.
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
  const { items } = groups;
  // Only Personal reads its memories; other plugins have no Memory tab.
  const { snapshot } = useMemorySnapshot(memory);
  const counts: [PluginKindTab, number][] = [
    ['command', items.commands.length],
    ['skill', items.skills.length],
    ['agent', items.agents.length],
    ['mcp', items.mcp.length],
    ['memory', memory ? 1 : 0],
    ['preset', presets.length],
    ['settings', settings ? 1 : 0],
  ];
  const tabs = counts.filter(([, count]) => count > 0);
  const [chosen, setChosen] = useState<PluginKindTab | null>(openSettings ? 'settings' : null);
  const first = tabs[0]?.[0];
  if (!first) return null;
  const active = tabs.some(([kind]) => kind === chosen) && chosen ? chosen : first;
  return (
    <Tabs
      value={active}
      onValueChange={(value) => {
        const tab = tabs.find(([kind]) => kind === value);
        if (tab) setChosen(tab[0]);
      }}
    >
      <TabStrip label={t('extensions.plugins.page.kindsLabel')}>
        {tabs.map(([kind, count]) => (
          <TabsTrigger key={kind} value={kind} className="flex-none px-2.5">
            {kind === 'preset'
              ? tPlugins('presets.tab')
              : kind === 'settings'
                ? tPlugins('settings.tab')
                : t(`extensions.plugins.kinds.${kind}`)}
            {(kind === 'memory' && !snapshot) || kind === 'settings' ? null : (
              <span className="text-muted-foreground tabular-nums">
                {kind === 'memory' ? snapshot?.units.length : count}
              </span>
            )}
          </TabsTrigger>
        ))}
      </TabStrip>
      {tabs.map(([kind]) => (
        <TabsContent
          key={kind}
          value={kind}
          forceMount={kind === 'settings' || undefined}
          className="plugin-item-tab data-[state=inactive]:hidden"
        >
          {kind === 'settings' ? (
            settings
          ) : kind === 'memory' ? (
            <PluginMemoryGroup snapshot={snapshot} showTitle={false} />
          ) : kind === 'preset' ? (
            <PluginPresetsGroup title={tPlugins('presets.tab')} rows={presets} />
          ) : (
            <PluginItemGroups {...groups} only={kind} />
          )}
        </TabsContent>
      ))}
    </Tabs>
  );
}
