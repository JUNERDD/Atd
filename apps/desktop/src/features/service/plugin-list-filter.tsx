import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Tabs, TabsContent, TabsTrigger } from '@atd/ui/components/tabs';
import { TabStrip } from '../../components/tab-strip';

/** What the Extensions list shows: every plugin, or the apps the agent built (C21). */
export type PluginListFilter = 'all' | 'apps';

const FILTERS: readonly PluginListFilter[] = ['all', 'apps'];

/**
 * The Extensions list under its filter tabs (Figma `App / Plugin list content · Rhea`, its Filter
 * tabs row): All, the plugins, and Apps, every app whether or not it became a plugin yet, each
 * with its count once its list has loaded. The tabs sit between the heading and the scrolling
 * list, so the filter stays in view while the list scrolls; `children` is the shown filter's list.
 */
export function PluginListFilterTabs({
  filter,
  counts,
  onChange,
  children,
}: {
  filter: PluginListFilter;
  /** Each filter's count, or null while its list has not loaded. */
  counts: Record<PluginListFilter, number | null>;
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
      <TabStrip label={t('extensions.plugins.filter.label')} className="shrink-0">
        {FILTERS.map((value) => {
          const label = t(`extensions.plugins.filter.${value}`);
          const count = counts[value];
          return (
            <TabsTrigger
              key={value}
              value={value}
              className="flex-none px-2.5"
              // The count beside the label reads as one name, as the memory filters' do.
              aria-label={count === null ? undefined : `${label} (${String(count)})`}
            >
              {label}
              {count === null ? null : (
                <span className="text-muted-foreground tabular-nums">{count}</span>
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
