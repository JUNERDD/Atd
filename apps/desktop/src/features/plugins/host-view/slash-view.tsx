import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { HostViewTree } from '@atd/agent-contracts';
import { rankByQuery } from '@atd/ui/lib/fuzzy-match';
import type { ComposerEditorCommands } from '../../composer-editor/editor-commands';
import { runPluginCommand } from '../../agent/plugin-command-run';
import { useAgentCommands } from '../../agent/use-agent';
import { pluginQuickCommands, type QuickActions } from '../../quick-panel/quick-commands';
import type { QuickOption, QuickView } from '../../quick-panel/quick-options';
import type { TriggerState } from '../../quick-panel/trigger';
import { PluginGlyph } from '../plugin-glyph';
import { useContributions } from '../use-contributions';
import { usePluginView } from '../use-plugin-view';
import type { PluginViewTarget } from './view-session';
import { openPluginView } from './plugin-view-store';
import { slashDrillView } from './slash-view-content';
import { runViewAction, type ActionPlace, type LeafAction } from './view-actions';

type Trigger = Extract<TriggerState, { kind: 'slash' }>;

/** The view `view` of `pluginId` to open, the same object while both stay; null without one. */
function useViewTarget(pluginId?: string, view?: string): PluginViewTarget | null {
  return useMemo(() => (pluginId && view ? { pluginId, view } : null), [pluginId, view]);
}

/** What the `/` list gets from the slot's contributions and plugins. */
export interface PluginSlash {
  /**
   * The `/` list's command rows in the slot's arranged order (`entries('slash')`): the built-in
   * rows `builtins` holds by name, left out where the layout hides them, and the enabled plugin
   * commands that match `query`. Best match first while a query narrows them, ties in that order.
   */
  rows: (query: string, builtins: ReadonlyMap<string, QuickOption>) => QuickOption[];
  /** The view a `/<command> ` drill opened; null while none is. */
  drill: QuickView | null;
}

/**
 * The plugin commands the `/` list shows (`slash` contributions) and the drill-down of a view
 * command. A view row drills (`/<id> `) and the drill opens the view; a runtime command runs in its
 * plugin and a prompt command opens its input step, each after the trigger text is cleared. In the
 * drill, a list or grid becomes the panel's rows (Return runs an item's primary action) and the
 * query filters it (or goes to the plugin, when it filters); other nodes show in place of the
 * rows. What needs focus or a menu moves to the panel overlay with the same instance: a form, an
 * item whose first action is a menu, and the whole view on request; a pushed view opens there.
 * Copying or opening a link ends the drill.
 */
export function usePluginSlash({
  trigger,
  editor,
  actions,
}: {
  trigger: Trigger | null;
  editor: ComposerEditorCommands;
  actions: QuickActions;
}): PluginSlash {
  const { t } = useTranslation('plugins');
  const entries = useContributions().entries('slash');
  const agentCommands = useAgentCommands();
  const commands = useMemo(() => {
    const byId = new Map(agentCommands.map((command) => [command.id, command]));
    return pluginQuickCommands(entries).flatMap((quick) => {
      const command = byId.get(quick.entry.commandId);
      return command?.enabled ? [{ ...quick, command }] : [];
    });
  }, [entries, agentCommands]);
  const drillId = trigger?.drill?.command;
  const drilled = commands.find((quick) => quick.id === drillId && quick.entry.handler === 'view');
  const target = useViewTarget(drilled?.entry.pluginId, drilled?.entry.view);
  const view = usePluginView(target, editor.clearTrigger);
  const { instance, search, state } = view;
  const tree = state.status === 'ready' ? state.tree : null;
  const query = trigger?.drill?.query ?? '';
  const title = drilled?.entry.title ?? '';

  // Under plugin filtering the query goes to the plugin, once it differs from what it showed.
  const searched = useRef('');
  useEffect(() => {
    searched.current = '';
  }, [target]);
  const filtering = tree && 'filtering' in tree.node ? tree.node.filtering : undefined;
  useEffect(() => {
    if (filtering !== 'plugin' || query === searched.current) return;
    searched.current = query;
    search(query);
  }, [filtering, query, search]);

  const { clearTrigger } = editor;
  // A form takes focus, which stays in the editor here, so it opens over the panel instead.
  const formTree = tree?.node.type === 'form' ? tree : null;
  useEffect(() => {
    if (!formTree || !target) return;
    openPluginView({ ...target, handoff: { instance, tree: formTree } }, title);
    clearTrigger();
  }, [clearTrigger, formTree, instance, target, title]);

  const pluginRows = (typed: string): QuickOption[] =>
    rankByQuery(commands, typed, (quick) => ({
      title: quick.entry.title,
      description: quick.entry.description,
      id: quick.id,
    })).map(({ item: { id, entry, command }, match }) => ({
      value: `plugin:${entry.id}`,
      icon: <PluginGlyph icon={entry.icon} name={entry.pluginName} />,
      title: entry.title,
      description: entry.description || undefined,
      ranges: match?.ranges,
      status: `/${id}`,
      score: match?.score,
      select: () => {
        if (entry.handler === 'view') {
          editor.replaceTrigger(`/${id} `);
          return;
        }
        // Clear first: opening an input step unmounts the composer.
        clearTrigger();
        if (command.dispatch !== undefined) void runPluginCommand(command);
        else actions.chooseCommand(command.id);
      },
    }));

  const rows = (typed: string, builtins: ReadonlyMap<string, QuickOption>) => {
    const plugin = new Map(pluginRows(typed).map((row) => [row.value, row]));
    const ordered = entries.flatMap((entry) => {
      const row =
        entry.kind === 'builtin' ? builtins.get(entry.name) : plugin.get(`plugin:${entry.id}`);
      return row ? [row] : [];
    });
    return typed.trim() ? ordered.sort((a, b) => (b.score ?? 0) - (a.score ?? 0)) : ordered;
  };

  if (!drilled || !target) return { rows, drill: null };
  const handOver = (open: HostViewTree) => {
    openPluginView({ ...target, handoff: { instance, tree: open } }, title);
    clearTrigger();
  };
  const host = {
    pluginId: target.pluginId,
    send: view.send,
    push: (pushed: PluginViewTarget, pushedTitle: string) => {
      openPluginView(pushed, pushedTitle);
      clearTrigger();
    },
  };
  const run = (action: LeafAction, place: ActionPlace) => {
    runViewAction(action, host, place);
    if (action.kind === 'copy' || action.kind === 'url') clearTrigger();
  };
  return {
    rows,
    drill: slashDrillView(view, query, { entry: drilled.entry, run, handOver }, t),
  };
}
