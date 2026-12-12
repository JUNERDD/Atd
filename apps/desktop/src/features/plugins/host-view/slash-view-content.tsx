import type { ReactNode } from 'react';
import { AppWindow } from 'lucide-react';
import type { TFunction } from 'i18next';
import type { ContributionCommandEntry, HostViewTree } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import type { QuickGroup, QuickOption, QuickView } from '../../quick-panel/quick-options';
import { PluginGlyph } from '../plugin-glyph';
import type { PluginView } from '../use-plugin-view';
import type { ActionPlace, LeafAction } from './view-actions';
import { ViewDetailContent } from './view-node';
import { ViewErrorNode, ViewFailureMessage, ViewLoading, ViewMessage } from './view-states';
import { filteredSections, isCollection, type CollectionNode } from './view-tree';

/** What the `/` drill of a view command shows its view with. */
export interface SlashViewParts {
  /** The command the drill opened, for its plugin's name and glyph. */
  entry: ContributionCommandEntry;
  /** Runs an action of the view; copying or opening a link also ends the drill. */
  run: (action: LeafAction, place: ActionPlace) => void;
  /** Moves the view, as it is, to the panel overlay, where focus and menus work. */
  handOver: (tree: HostViewTree) => void;
}

/**
 * A list or grid as the panel's rows: a section per group, headed by its title (else the view's,
 * else the command's), filtered by Atd unless the plugin filters. Return runs an item's primary
 * action; an item whose first action is a menu opens in the overlay, where its menu is. A last
 * row opens the whole view in the overlay, for the actions after the primary ones.
 */
function collectionGroups(
  tree: HostViewTree,
  node: CollectionNode,
  query: string,
  { entry, run, handOver }: SlashViewParts,
  t: TFunction<'plugins'>,
): QuickGroup[] {
  const glyph = <PluginGlyph icon={entry.icon} name={entry.pluginName} />;
  const groups = filteredSections(node, query).map((section): QuickGroup => ({
    id: `plugin-view:${section.id}`,
    heading: section.title ?? tree.title ?? entry.title,
    icon: glyph,
    options: section.items.map((item): QuickOption => {
      const primary = item.actions?.[0];
      const place = { item: item.id, section: section.id };
      return {
        value: `plugin-view:${section.id}\n${item.id}`,
        icon: <PluginGlyph icon={item.icon} name={entry.pluginName} />,
        title: item.title,
        description: item.subtitle,
        status: item.accessories?.map((accessory) => accessory.text).join(' · ') || undefined,
        select: () => {
          if (primary?.kind === 'menu') handOver(tree);
          else if (primary) run(primary, place);
        },
      };
    }),
  }));
  const open: QuickGroup = {
    id: 'plugin-view:open',
    options: [
      {
        value: 'plugin-view:open',
        icon: <AppWindow />,
        title: t('hostView.openInPanel'),
        select: () => handOver(tree),
      },
    ],
  };
  return [...groups, open];
}

/**
 * A view's node other than a list or grid, shown in place of the rows: a detail's Markdown and
 * metadata, or the empty, error or progress state. Its primary action runs here; the others, and
 * menus, are a press away in the overlay ("Open in panel"). Nothing here takes focus, which stays
 * in the editor.
 */
function slashViewBody(
  tree: HostViewTree,
  view: PluginView,
  { entry, run, handOver }: SlashViewParts,
  t: TFunction<'plugins'>,
): ReactNode {
  const { node } = tree;
  const actions = node.type === 'detail' || node.type === 'empty' ? (node.actions ?? []) : [];
  const [primary] = actions;
  const leaf = primary?.kind === 'menu' ? undefined : primary;
  const buttons = actions.length ? (
    <div className="flex flex-wrap items-center gap-2">
      {leaf ? (
        <Button
          type="button"
          variant={leaf.destructive ? 'destructive' : 'default'}
          onClick={() => run(leaf, {})}
        >
          {leaf.icon ? <PluginGlyph icon={leaf.icon} name={entry.pluginName} /> : null}
          {leaf.title}
        </Button>
      ) : null}
      {actions.length > (leaf ? 1 : 0) ? (
        <Button type="button" variant="outline" onClick={() => handOver(tree)}>
          {t('hostView.openInPanel')}
        </Button>
      ) : null}
    </div>
  ) : null;
  switch (node.type) {
    case 'detail':
      return (
        <div className="flex flex-col gap-4 p-4">
          <ViewDetailContent node={node} />
          {buttons}
        </div>
      );
    case 'empty':
      return (
        <ViewMessage
          icon={node.icon ? <PluginGlyph icon={node.icon} name={entry.pluginName} /> : undefined}
          title={node.title}
          description={node.description}
        >
          {buttons}
        </ViewMessage>
      );
    case 'error':
      return <ViewErrorNode node={node} onRetry={() => view.send({ type: 'refresh' })} />;
    case 'loading':
      return <ViewLoading label={node.label} search={false} />;
    // Rows show a list or grid, and a form opens over the panel.
    case 'list':
    case 'grid':
    case 'form':
      return null;
  }
}

/**
 * The `/` drill of a view command for the view's current state: progress, rows for a list or
 * grid, or its other node (or why it cannot be shown, with Retry) in place of the rows. A form
 * shows progress here while it moves to the overlay.
 */
export function slashDrillView(
  view: PluginView,
  query: string,
  parts: SlashViewParts,
  t: TFunction<'plugins'>,
): QuickView {
  const { state } = view;
  if (state.status === 'loading' || (state.status === 'ready' && state.tree.node.type === 'form'))
    return { query, groups: [], empty: t('hostView.loading') };
  if (state.status === 'failed')
    return {
      query,
      groups: [],
      empty: null,
      body: <ViewFailureMessage failure={state.failure} onRetry={view.retry} />,
    };
  const { tree } = state;
  if (isCollection(tree.node))
    return {
      query,
      groups: collectionGroups(tree, tree.node, query, parts, t),
      empty: t('hostView.noMatches'),
    };
  return {
    query,
    groups: [],
    empty: null,
    body: slashViewBody(tree, view, parts, t),
  };
}
