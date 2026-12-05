import { Fragment, type MouseEvent } from 'react';
import { Ellipsis } from 'lucide-react';
import type { HostViewAction } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import { IconButton } from '../../../components/icon-button';
import {
  ItemMenuGroup,
  ItemMenuItem,
  ItemMenuLabel,
  ItemMenuSeparator,
} from '../../../components/item-menu';
import { PluginGlyph } from '../plugin-glyph';
import type { LeafAction } from './view-actions';

/**
 * Actions as rows of a menu (the More menu and its right-click twin, `item-menu.tsx`). A `menu`
 * action becomes a labeled group of its actions after the others, so every action is one choice
 * away; plugin text is shown as sent.
 */
export function ViewActionItems({
  actions,
  pluginName,
  onRun,
}: {
  actions: readonly HostViewAction[];
  pluginName: string;
  onRun: (action: LeafAction) => void;
}) {
  const leaves = actions.filter((action) => action.kind !== 'menu');
  const menus = actions.filter((action) => action.kind === 'menu');
  return (
    <>
      {leaves.map((action, index) => (
        <ItemMenuItem
          // Actions have no ids of their own; a view's list of them is fixed while it shows.
          key={index}
          variant={action.destructive ? 'destructive' : 'default'}
          onSelect={() => onRun(action)}
        >
          {action.icon ? <PluginGlyph icon={action.icon} name={pluginName} /> : null}
          <span className="min-w-0 flex-1 truncate">{action.title}</span>
        </ItemMenuItem>
      ))}
      {menus.map((menu, index) => (
        <Fragment key={`menu-${index}`}>
          {leaves.length > 0 || index > 0 ? <ItemMenuSeparator /> : null}
          <ItemMenuGroup>
            <ItemMenuLabel>{menu.title}</ItemMenuLabel>
            <ViewActionItems actions={menu.actions} pluginName={pluginName} onRun={onRun} />
          </ItemMenuGroup>
        </Fragment>
      ))}
    </>
  );
}

/**
 * A More button for actions beyond the primary one. It opens a menu, so it has no tooltip; inside
 * a row it keeps its press to itself, so the row's own action does not run too.
 */
export function ViewActionsButton({
  label,
  actions,
  pluginName,
  onRun,
}: {
  label: string;
  actions: readonly HostViewAction[];
  pluginName: string;
  onRun: (action: LeafAction) => void;
}) {
  const stop = (event: MouseEvent) => event.stopPropagation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          label={label}
          tooltip={false}
          className="shrink-0"
          onClick={stop}
          onPointerUp={stop}
        >
          <Ellipsis />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={stop}>
        <ViewActionItems actions={actions} pluginName={pluginName} onRun={onRun} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A node's actions as buttons: the primary one (a `menu` first opens its menu instead), then a
 * More menu for the rest.
 */
export function ViewActionBar({
  actions,
  pluginName,
  moreLabel,
  onRun,
}: {
  actions: readonly HostViewAction[];
  pluginName: string;
  moreLabel: string;
  onRun: (action: LeafAction) => void;
}) {
  const [primary, ...rest] = actions;
  if (!primary) return null;
  const more = primary.kind === 'menu' ? actions : rest;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {primary.kind === 'menu' ? null : (
        <Button
          type="button"
          variant={primary.destructive ? 'destructive' : 'default'}
          onClick={() => onRun(primary)}
        >
          {primary.icon ? <PluginGlyph icon={primary.icon} name={pluginName} /> : null}
          {primary.title}
        </Button>
      )}
      {more.length ? (
        <ViewActionsButton label={moreLabel} actions={more} pluginName={pluginName} onRun={onRun} />
      ) : null}
    </div>
  );
}
