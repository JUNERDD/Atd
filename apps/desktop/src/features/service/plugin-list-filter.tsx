import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Tabs, TabsContent, TabsTrigger } from '@atd/ui/components/tabs';
import { cn } from '@atd/ui/lib/utils';
import { TabStrip } from '../../components/tab-strip';
import type { PluginGroupKind } from './plugin-item-groups';

/**
 * What the Extensions list shows: every plugin; one kind of item from every plugin (skills,
 * commands, subagents or MCP servers); or the apps the agent built (C21).
 */
export type PluginListFilter = 'all' | PluginGroupKind | 'apps';

const FILTERS: readonly PluginListFilter[] = ['all', 'skill', 'command', 'agent', 'mcp', 'apps'];

/**
 * The Extensions list under its filter tabs (Figma `App / Plugin list content · Rhea`, its Filter
 * tabs row): All, the plugins; Skills, Commands, Subagents and MCP, each that kind's items across
 * the plugins (`PluginListKindList`); and Apps, every app whether or not it became a plugin yet,
 * each with its count. The counts show together once every list has answered, as the memory
 * filters' do: the lists answer at different moments, and a count joining one tab at a time would
 * widen the strip and shift the tabs after it again with each answer. While the lists are still on
 * their first read (`reading`) the strip keeps its place but stays hidden, so it shows once, with
 * its counts, and the list under it does not move. The strip scrolls sideways when the tabs
 * outgrow the width (`TabStrip`). The tabs sit between the heading and the scrolling list, so the
 * filter stays in view while the list scrolls; `children` is the shown filter's list.
 */
export function PluginListFilterTabs({
  filter,
  counts,
  reading,
  onChange,
  children,
}: {
  filter: PluginListFilter;
  /** Every filter's count, or null until all of their lists have loaded. */
  counts: Record<PluginListFilter, number> | null;
  /** The lists are still on their first read: the strip waits, hidden, in its place. */
  reading: boolean;
  onChange: (filter: PluginListFilter) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation('settings');
  return (
    <Tabs
      value={filter}
      onValueChange={(value) => {
        const next = FILTERS.find((entry) => entry === value);
        if (next) onChange(next);
      }}
      className="settings-extension-body gap-4"
    >
      <TabStrip
        label={t('extensions.plugins.filter.label')}
        className={cn('shrink-0', reading && 'invisible')}
      >
        {FILTERS.map((value) => {
          const label = t(`extensions.plugins.filter.${value}`);
          return (
            <TabsTrigger
              key={value}
              value={value}
              className="flex-none px-2.5"
              // The count beside the label reads as one name, as the memory filters' do.
              aria-label={counts ? `${label} (${String(counts[value])})` : undefined}
            >
              {label}
              {counts && (
                <span className="text-muted-foreground tabular-nums">{counts[value]}</span>
              )}
            </TabsTrigger>
          );
        })}
      </TabStrip>
      <TabsContent value={filter} className="flex min-h-0 min-w-0 flex-col">
        {children}
      </TabsContent>
    </Tabs>
  );
}
