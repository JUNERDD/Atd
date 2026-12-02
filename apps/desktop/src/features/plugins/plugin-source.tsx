import type { ComponentProps } from 'react';
import { Blocks } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@atd/ui/components/badge';
import { Button } from '@atd/ui/components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@atd/ui/components/tooltip';
import { cn } from '@atd/ui/lib/utils';
import type { CommandDefinition } from '../../client/agent/command-schema';
import { ItemMenuItem } from '../../components/item-menu';
import { PluginGlyph } from './plugin-glyph';
import type { CommandEntry, PluginItem } from './slot-entries';

/**
 * Names the plugin an entry comes from (T8-B "Plugin source badge", Kind=Name): a secondary badge
 * with the plugin mark and its name, which truncates. Plugin text arrives resolved from the
 * service, so the name is never translated.
 */
export function PluginSourceBadge({
  name,
  id,
  className,
}: {
  name: string;
  /** For a row that names the badge in its accessible description. */
  id?: string;
  className?: string;
}) {
  const { t } = useTranslation('panel');
  return (
    <Badge
      id={id}
      variant="secondary"
      className={cn('max-w-32 min-w-0', className)}
      title={t('slots.from', { name })}
    >
      <Blocks aria-hidden="true" />
      <span className="truncate">{name}</span>
    </Badge>
  );
}

/**
 * A plugin entry as a menu row: its icon (or its plugin's initial), its title, and its source
 * badge at the end. It renders as the item of whichever menu holds it (`item-menu.tsx`), so a More
 * menu and its right-click twin list the same rows. A long title truncates on screen only.
 */
export function PluginMenuItem({
  item: { entry, command },
  disabled,
  onRun,
}: {
  item: PluginItem;
  disabled?: boolean | undefined;
  onRun: (command: CommandDefinition) => void;
}) {
  const { t } = useTranslation('panel');
  return (
    <ItemMenuItem disabled={disabled} onSelect={() => onRun(command)}>
      <PluginGlyph icon={entry.icon} name={entry.pluginName} />
      <span className="max-w-64 min-w-0 flex-1 truncate" title={entry.title}>
        {entry.title}
      </span>
      <span className="sr-only">{t('slots.from', { name: entry.pluginName })}</span>
      <PluginSourceBadge name={entry.pluginName} className="ml-auto" />
    </ItemMenuItem>
  );
}

/** One `PluginMenuItem` per entry, in order. */
export function PluginMenuItems({
  items,
  disabled,
  onRun,
}: {
  items: readonly PluginItem[];
  disabled?: boolean | undefined;
  onRun: (command: CommandDefinition) => void;
}) {
  return items.map((item) => (
    <PluginMenuItem key={item.key} item={item} disabled={disabled} onRun={onRun} />
  ));
}

/**
 * A plugin entry as an icon button (the panel header, a message's actions): its icon or its
 * plugin's initial, named by its title, with a tooltip of the title over a "From <plugin>" line.
 */
export function PluginEntryButton({
  entry,
  tooltipSide = 'bottom',
  ...props
}: Omit<ComponentProps<typeof Button>, 'children'> & {
  entry: CommandEntry;
  tooltipSide?: ComponentProps<typeof TooltipContent>['side'];
}) {
  const { t } = useTranslation('panel');
  const source = t('slots.from', { name: entry.pluginName });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={entry.title}
          aria-description={source}
          {...props}
        >
          <PluginGlyph icon={entry.icon} name={entry.pluginName} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side={tooltipSide} sideOffset={4} className="flex-col items-start gap-0.5">
        <span>{entry.title}</span>
        <span className="text-background/70">{source}</span>
      </TooltipContent>
    </Tooltip>
  );
}
