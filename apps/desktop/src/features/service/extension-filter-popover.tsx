import { useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MARKETPLACE_CATEGORIES } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@atd/ui/components/popover';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Switch } from '@atd/ui/components/switch';
import {
  countExploreActiveFilters,
  countInstalledActiveFilters,
  type ExploreFilterState,
  type ExploreShelfFilter,
  type ExtensionBrowseMode,
  type InstalledFilterState,
  type InstalledGroupBy,
  type InstalledKindFilter,
  type InstalledStatusCounts,
  type InstalledStatusFilter,
} from './extension-filter-model';

const EXPLORE_SHELVES: readonly ExploreShelfFilter[] = ['all', ...MARKETPLACE_CATEGORIES];
const PRIMARY_TYPES: readonly InstalledKindFilter[] = ['all', 'plugins', 'apps', 'workspace'];
const CAPABILITY_TYPES: readonly InstalledKindFilter[] = ['skill', 'command', 'mcp', 'agent'];
const STATUS_OPTIONS: readonly InstalledStatusFilter[] = [
  'all',
  'attention',
  'enabled',
  'disabled',
  'updates',
];
const GROUP_OPTIONS: readonly InstalledGroupBy[] = ['status', 'category', 'source'];

interface FilterOption<T extends string> {
  value: T;
  label: string;
}

function FilterOptionSection<T extends string>({
  title,
  options,
  active,
  onSelect,
}: {
  title: string;
  options: readonly FilterOption<T>[];
  active: T;
  onSelect: (value: T) => void;
}) {
  return (
    <fieldset className="extension-filter-section">
      <legend className="extension-filter-section-title">{title}</legend>
      <div className="extension-filter-options">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className="extension-filter-option"
            aria-pressed={active === option.value}
            onClick={() => onSelect(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Unified toolbar Filter popover for both Explore (category shelf + hide installed) and Installed
 * (type, capability, status with scoped counts, and grouping). Uses `material="backdrop"` so
 * conditional sections expand and collapse without WebKit glass compositing artifacts.
 */
export function ExtensionFilterPopover({
  mode,
  exploreFilter,
  installedFilter,
  statusCounts,
  hasAttentionHint,
  onExploreChange,
  onInstalledChange,
  onReset,
}: {
  mode: ExtensionBrowseMode;
  exploreFilter: ExploreFilterState;
  installedFilter: InstalledFilterState;
  statusCounts: InstalledStatusCounts;
  hasAttentionHint: boolean;
  onExploreChange: (patch: Partial<ExploreFilterState>) => void;
  onInstalledChange: (patch: Partial<InstalledFilterState>) => void;
  onReset: () => void;
}) {
  const { t } = useTranslation('settings');
  const [open, setOpen] = useState(false);

  const activeCount =
    mode === 'explore'
      ? countExploreActiveFilters(exploreFilter)
      : countInstalledActiveFilters(installedFilter);
  const showStatusSection = installedFilter.kind !== 'workspace';
  const showGroupSection =
    (installedFilter.kind === 'all' || installedFilter.kind === 'plugins') &&
    installedFilter.status === 'all';

  const shelfOptions: FilterOption<ExploreShelfFilter>[] = EXPLORE_SHELVES.map((value) => ({
    value,
    label: t(`extensions.marketplace.shelves.${value}`),
  }));

  const primaryTypeOptions: FilterOption<InstalledKindFilter>[] = PRIMARY_TYPES.map((value) => ({
    value,
    label: t(`extensions.filter.types.${value}`),
  }));

  const capabilityOptions: FilterOption<InstalledKindFilter>[] = CAPABILITY_TYPES.map((value) => ({
    value,
    label: t(`extensions.filter.types.${value}`),
  }));

  const statusOptions: FilterOption<InstalledStatusFilter>[] = STATUS_OPTIONS.map((value) => {
    if (value === 'attention' && statusCounts.attention > 0) {
      return {
        value,
        label: t('extensions.filter.statuses.attentionCount', { count: statusCounts.attention }),
      };
    }
    if (value === 'updates' && statusCounts.updates > 0) {
      return {
        value,
        label: t('extensions.filter.statuses.updatesCount', { count: statusCounts.updates }),
      };
    }
    return { value, label: t(`extensions.filter.statuses.${value}`) };
  });

  const groupOptions: FilterOption<InstalledGroupBy>[] = GROUP_OPTIONS.map((value) => ({
    value,
    label: t(`extensions.filter.groups.${value}`),
  }));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          className="extension-filter-trigger"
          data-active={activeCount > 0 || open ? 'true' : undefined}
          aria-label={t('extensions.filter.buttonAria')}
        >
          <SlidersHorizontal data-icon="inline-start" aria-hidden />
          <span>{t('extensions.filter.button')}</span>
          {activeCount > 0 ? (
            <span className="text-xs text-muted-foreground tabular-nums">{activeCount}</span>
          ) : hasAttentionHint ? (
            <span className="extension-status-dot" data-tone="amber" aria-hidden />
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" material="backdrop" className="extension-filter-popover">
        <ScrollArea className="extension-filter-scroll min-h-0 flex-1" gutter="none">
          <div className="extension-filter-sections">
            {mode === 'explore' ? (
              <>
                <FilterOptionSection
                  title={t('extensions.filter.categorySection')}
                  options={shelfOptions}
                  active={exploreFilter.shelf}
                  onSelect={(shelf) => onExploreChange({ shelf })}
                />
                <hr className="extension-filter-divider" />
                <label className="extension-filter-toggle">
                  <span>{t('extensions.filter.hideInstalled')}</span>
                  <Switch
                    size="sm"
                    checked={exploreFilter.hideInstalled}
                    onCheckedChange={(hideInstalled) => onExploreChange({ hideInstalled })}
                  />
                </label>
              </>
            ) : (
              <>
                <FilterOptionSection
                  title={t('extensions.filter.typeSection')}
                  options={primaryTypeOptions}
                  active={installedFilter.kind}
                  onSelect={(kind) => onInstalledChange({ kind })}
                />
                <FilterOptionSection
                  title={t('extensions.filter.capabilitySection')}
                  options={capabilityOptions}
                  active={installedFilter.kind}
                  onSelect={(kind) => onInstalledChange({ kind })}
                />
                {showStatusSection ? (
                  <>
                    <hr className="extension-filter-divider" />
                    <FilterOptionSection
                      title={t('extensions.filter.statusSection')}
                      options={statusOptions}
                      active={installedFilter.status}
                      onSelect={(status) => onInstalledChange({ status })}
                    />
                  </>
                ) : null}
                {showGroupSection ? (
                  <>
                    <hr className="extension-filter-divider" />
                    <FilterOptionSection
                      title={t('extensions.filter.groupSection')}
                      options={groupOptions}
                      active={installedFilter.groupBy}
                      onSelect={(groupBy) => onInstalledChange({ groupBy })}
                    />
                  </>
                ) : null}
              </>
            )}
          </div>
        </ScrollArea>
        <div className="extension-filter-footer">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-muted-foreground"
            disabled={activeCount === 0}
            onClick={() => {
              onReset();
              setOpen(false);
            }}
          >
            {t('extensions.filter.resetDefault')}
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(false)}>
            {t('extensions.filter.done')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Dismissible active-filter chips rendered directly under the Extensions heading toolbar. Returns
 * `null` when all filters are at their defaults so zero vertical space is consumed at rest.
 */
export function ExtensionActiveFilterChips({
  mode,
  exploreFilter,
  installedFilter,
  onExploreChange,
  onInstalledChange,
  onClearAll,
}: {
  mode: ExtensionBrowseMode;
  exploreFilter: ExploreFilterState;
  installedFilter: InstalledFilterState;
  onExploreChange: (patch: Partial<ExploreFilterState>) => void;
  onInstalledChange: (patch: Partial<InstalledFilterState>) => void;
  onClearAll: () => void;
}) {
  const { t } = useTranslation('settings');
  const chips: Array<{ key: string; label: string; onClear: () => void }> = [];

  if (mode === 'explore') {
    if (exploreFilter.shelf !== 'all') {
      chips.push({
        key: 'shelf',
        label: t(`extensions.marketplace.shelves.${exploreFilter.shelf}`),
        onClear: () => onExploreChange({ shelf: 'all' }),
      });
    }
    if (exploreFilter.hideInstalled) {
      chips.push({
        key: 'hideInstalled',
        label: t('extensions.filter.uninstalledOnlyChip'),
        onClear: () => onExploreChange({ hideInstalled: false }),
      });
    }
  } else {
    if (installedFilter.kind !== 'all') {
      chips.push({
        key: 'kind',
        label: t(`extensions.filter.types.${installedFilter.kind}`),
        onClear: () => onInstalledChange({ kind: 'all' }),
      });
    }
    if (installedFilter.kind !== 'workspace' && installedFilter.status !== 'all') {
      chips.push({
        key: 'status',
        label: t(`extensions.filter.statuses.${installedFilter.status}`),
        onClear: () => onInstalledChange({ status: 'all' }),
      });
    }
    if (
      (installedFilter.kind === 'all' || installedFilter.kind === 'plugins') &&
      installedFilter.status === 'all' &&
      installedFilter.groupBy !== 'status'
    ) {
      chips.push({
        key: 'groupBy',
        label: t('extensions.filter.groupChip', {
          group: t(`extensions.filter.groups.${installedFilter.groupBy}`),
        }),
        onClear: () => onInstalledChange({ groupBy: 'status' }),
      });
    }
  }

  if (!chips.length) return null;

  return (
    <div className="extension-active-chips">
      {chips.map((chip) => (
        <button
          key={chip.key}
          type="button"
          className="extension-filter-chip"
          onClick={chip.onClear}
        >
          <span>{chip.label}</span>
          <X className="size-3 opacity-65" aria-hidden />
        </button>
      ))}
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="text-muted-foreground"
        onClick={onClearAll}
      >
        {t('extensions.filter.clearAll')}
      </Button>
    </div>
  );
}
