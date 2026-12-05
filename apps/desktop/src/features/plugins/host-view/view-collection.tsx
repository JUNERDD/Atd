import { useTranslation } from 'react-i18next';
import type { HostViewItem, HostViewSection } from '@atd/agent-contracts';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@atd/ui/components/command';
import { Spinner } from '@atd/ui/components/spinner';
import { ItemContextMenu } from '../../../components/item-menu';
import { PluginGlyph } from '../plugin-glyph';
import type { ActionPlace, LeafAction } from './view-actions';
import { ViewActionItems, ViewActionsButton } from './view-menu';
import { filteredSections, type CollectionNode } from './view-tree';

type RunAction = (action: LeafAction, place: ActionPlace) => void;

/**
 * One item: its icon, title and subtitle, its accessories, and a More menu (also on right-click)
 * for the actions after the primary one, which Return or a click runs. An item whose first action
 * is a menu has no primary action: all of them are in More.
 */
function ViewItemRow({
  item,
  section,
  pluginName,
  grid,
  onRun,
}: {
  item: HostViewItem;
  section: HostViewSection;
  pluginName: string;
  grid: boolean;
  onRun: RunAction;
}) {
  const { t } = useTranslation('plugins');
  const actions = item.actions ?? [];
  const primary = actions[0]?.kind === 'menu' ? undefined : actions[0];
  const more = primary ? actions.slice(1) : actions;
  const place = { item: item.id, section: section.id };
  const run = (action: LeafAction) => onRun(action, place);
  const menu = more.length ? (
    <ViewActionItems actions={more} pluginName={pluginName} onRun={run} />
  ) : null;
  const trailing = (item.accessories?.length ?? 0) > 0 || more.length > 0;
  return (
    <ItemContextMenu menu={menu}>
      <CommandItem
        value={`${section.id}\n${item.id}`}
        className={grid ? 'flex-col items-start' : undefined}
        onSelect={() => {
          if (primary) run(primary);
        }}
      >
        <PluginGlyph
          icon={item.icon}
          name={pluginName}
          {...(grid ? { className: 'size-6' } : {})}
        />
        <span className="flex w-full min-w-0 flex-1 flex-col">
          <span className="truncate" title={item.title}>
            {item.title}
          </span>
          {item.subtitle ? (
            <span className="truncate text-xs text-muted-foreground" title={item.subtitle}>
              {item.subtitle}
            </span>
          ) : null}
        </span>
        {trailing ? (
          <CommandShortcut className="flex max-w-1/2 shrink-0 items-center gap-2 tracking-normal">
            {item.accessories?.map((accessory, index) => (
              <span
                // Accessories have no ids; an item's are fixed until the plugin sends it again.
                key={index}
                className="min-w-0 truncate"
                title={accessory.tooltip ?? accessory.text}
              >
                {accessory.text}
              </span>
            ))}
            {more.length ? (
              <ViewActionsButton
                label={t('hostView.moreActionsFor', { title: item.title })}
                actions={more}
                pluginName={pluginName}
                onRun={run}
              />
            ) : null}
          </CommandShortcut>
        ) : null}
      </CommandItem>
    </ItemContextMenu>
  );
}

/**
 * A list or grid: a search field over its sections, filtered by Atd as the user types unless the
 * plugin filters (then the query goes to it), and progress while more results come or an event
 * waits. Keyboard choice and Return follow the command list's conventions.
 */
export function ViewCollection({
  node,
  pluginName,
  query,
  busy,
  onQuery,
  onRun,
}: {
  node: CollectionNode;
  pluginName: string;
  query: string;
  busy: boolean;
  onQuery: (query: string) => void;
  onRun: RunAction;
}) {
  const { t } = useTranslation('plugins');
  const sections = filteredSections(node, query);
  const grid = node.type === 'grid';
  return (
    <Command shouldFilter={false} className="min-h-0 flex-1 rounded-none bg-transparent px-2">
      <CommandInput
        value={query}
        onValueChange={onQuery}
        placeholder={node.searchPlaceholder ?? t('hostView.search')}
        aria-label={node.searchPlaceholder ?? t('hostView.search')}
        action={node.loading || busy ? <Spinner aria-label={t('hostView.loading')} /> : null}
      />
      <CommandList scrollShadow className="max-h-none min-h-0 flex-1 pb-2">
        <CommandEmpty>{t('hostView.noMatches')}</CommandEmpty>
        {sections.map((section) => (
          <CommandGroup
            key={section.id}
            heading={section.title}
            className={grid ? 'host-view-grid' : undefined}
            data-columns={node.type === 'grid' ? (node.columns ?? 3) : undefined}
          >
            {section.items.map((item) => (
              <ViewItemRow
                key={item.id}
                item={item}
                section={section}
                pluginName={pluginName}
                grid={grid}
                onRun={onRun}
              />
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </Command>
  );
}
