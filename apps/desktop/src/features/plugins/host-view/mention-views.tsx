import { useEffect, useMemo, useReducer, useRef } from 'react';
import type { ContributionCommandEntry } from '@atd/agent-contracts';
import { rankByQuery } from '@atd/ui/lib/fuzzy-match';
import type { ComposerEditorCommands } from '../../composer-editor/editor-commands';
import { useAgentCommands } from '../../agent/use-agent';
import type { QuickGroup, QuickOption } from '../../quick-panel/quick-options';
import { PluginGlyph } from '../plugin-glyph';
import { useContributions } from '../use-contributions';
import { openPluginView } from './plugin-view-store';
import { runViewAction, type ViewActionHost } from './view-actions';
import { PluginViewSession } from './view-session';
import { isCollection } from './view-tree';

/** Items one view lists in the `@` panel at most. */
const MENTION_ITEMS = 20;

interface MentionView {
  entry: ContributionCommandEntry;
  session: PluginViewSession;
}

/** The query a view last got, at `load` or in a `search`. */
function loadedQuery(session: PluginViewSession): string {
  return session.loadContext?.query ?? '';
}

/** One view's items as a group of the `@` panel, once it lists them. */
function mentionGroup(
  { entry, session }: MentionView,
  query: string,
  editor: ComposerEditorCommands,
): QuickGroup | null {
  const { state } = session.getSnapshot();
  if (state.status !== 'ready') return null;
  const { tree } = state;
  const { node } = tree;
  if (!isCollection(node)) return null;
  const items = node.sections.flatMap((section) =>
    section.items.map((item) => ({ item, section })),
  );
  // The plugin filters its own list; otherwise the query ranks it like the other sources.
  const ranked =
    node.filtering === 'plugin'
      ? items.map((item) => ({ item, match: null }))
      : rankByQuery(items, query, ({ item }) => ({
          title: item.title,
          description: item.subtitle,
          keywords: item.keywords?.join(' '),
        }));
  const host: ViewActionHost = {
    pluginId: session.target.pluginId,
    send: session.send,
    push: (target, title) => {
      openPluginView(target, title);
      editor.clearTrigger();
    },
  };
  return {
    id: `plugin-mention:${entry.id}`,
    heading: entry.title,
    icon: <PluginGlyph icon={entry.icon} name={entry.pluginName} />,
    options: ranked
      .slice(0, MENTION_ITEMS)
      .map(({ item: { item, section }, match }): QuickOption => ({
        value: `plugin-mention:${entry.id}\n${section.id}\n${item.id}`,
        score: match?.score,
        ranges: match
          ? { title: match.ranges.title, description: match.ranges.description }
          : undefined,
        icon: <PluginGlyph icon={item.icon} name={entry.pluginName} />,
        title: item.title,
        description: item.subtitle,
        status: item.accessories?.map((accessory) => accessory.text).join(' · ') || undefined,
        select: () => {
          const primary = item.actions?.[0];
          // A menu needs focus, which stays in the editor here, so the view opens over the panel.
          if (primary?.kind === 'menu')
            openPluginView(
              { ...session.target, handoff: { instance: session.instance, tree } },
              entry.title,
            );
          else if (primary) runViewAction(primary, host, { item: item.id, section: section.id });
          editor.clearTrigger();
        },
      })),
  };
}

/**
 * The views plugins place in the `@` panel (`mention` contributions, view commands only): while
 * `active`, each enabled one is open, loaded with the query typed so far, and lists its items as
 * a group headed by its command. The query ranks them as it does the other sources, or goes to
 * the plugin when it filters. A pick runs the item's primary action (an item whose first action
 * is a menu opens the view over the panel) and clears the trigger text. A view still loading
 * makes the panel wait before it reports no match; one that fails or shows anything but a list
 * or grid takes no room.
 */
export function usePluginMentionGroups({
  active,
  query,
  editor,
}: {
  active: boolean;
  query: string;
  editor: ComposerEditorCommands;
}): { groups: QuickGroup[]; loading: boolean } {
  const entries = useContributions().entries('mention');
  const agentCommands = useAgentCommands();
  const commands = useMemo(() => {
    const enabled = new Set(
      agentCommands.filter((command) => command.enabled).map((command) => command.id),
    );
    return entries.filter(
      (entry): entry is ContributionCommandEntry =>
        entry.kind === 'command' && entry.handler === 'view' && enabled.has(entry.commandId),
    );
  }, [entries, agentCommands]);
  const views = useMemo(
    () =>
      active
        ? commands.flatMap((entry): MentionView[] =>
            entry.view === undefined
              ? []
              : [
                  {
                    entry,
                    session: new PluginViewSession({ pluginId: entry.pluginId, view: entry.view }),
                  },
                ],
          )
        : [],
    [active, commands],
  );
  const [, changed] = useReducer((count: number) => count + 1, 0);
  const typed = useRef(query);
  const searched = useRef(new WeakMap<PluginViewSession, string>());
  useEffect(() => {
    typed.current = query;
  });
  // Each view loads with what was typed by the time it opens.
  useEffect(() => {
    const stops = views.flatMap(({ session }) => [
      session.subscribe(changed),
      session.start({ query: typed.current }),
    ]);
    return () => {
      for (const stop of stops) stop();
    };
  }, [views]);
  const { clearTrigger } = editor;
  useEffect(() => {
    const stops = views.map(({ session }) => session.whenClosed(clearTrigger));
    return () => {
      for (const stop of stops) stop();
    };
  }, [views, clearTrigger]);
  useEffect(() => {
    for (const { session } of views) {
      const { state } = session.getSnapshot();
      if (state.status !== 'ready' || !isCollection(state.tree.node)) continue;
      if (state.tree.node.filtering !== 'plugin') continue;
      if ((searched.current.get(session) ?? loadedQuery(session)) === query) continue;
      searched.current.set(session, query);
      session.search(query);
    }
  });
  return {
    groups: views.flatMap((view) => mentionGroup(view, query, editor) ?? []),
    loading: views.some(({ session }) => session.getSnapshot().state.status === 'loading'),
  };
}
