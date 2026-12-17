import { Fragment, Suspense, useSyncExternalStore, type ReactNode } from 'react';
import { AppWindow, Blocks, History, Search, Settings } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TaskContextState } from '@atd/agent-contracts';
import type { AgentTask } from '../../client/agent/task-schema';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import { IconButton } from '../../components/icon-button';
import { INLINE_CAP_QUERIES, inlinePluginCap } from './header-plugin-cap';
import { PluginEntryButton, PluginMenuItems } from '../plugins/plugin-source';
import { pluginItems, runEntry, useSlotItems, type PluginItem } from '../plugins/slot-entries';
import { PanelTitle } from './panel-title';
import { useConversationControls } from './transcript/conversation-controls';
import { HintButton } from './transcript/find/hint-button';
import { FIND_ACCELERATOR } from './transcript/find/use-find-shortcut';
import { PhoneButton } from '../voice/voice-entry';
import { UpdateButton } from './update-button';
import { preloadPanelView, SessionMenu } from './panel-view-loaders';
import type { PanelView } from './use-task-panel';

/**
 * The task panel's header on the unified title bar: the brand mark (a new chat), the view's title
 * (a conversation's renames in place), and the controls — updates, the conversation's session
 * menu, then the `panelHeader` slot in its arranged order (Interface layout hides or moves Find,
 * My apps, Tasks and the plugin entries; Settings stays last). Find shows while that conversation
 * is the one on screen and uncovered (it publishes its controls). My apps shows where the host
 * offers apps, outside a conversation, whose own controls would leave its title no room in a
 * narrow panel. My apps and Tasks each toggle their view against the new chat. Plugin entries past
 * the panel width's inline cap fold into one menu where the first of them would be.
 */
export function PanelHeader({
  view,
  taskId,
  title,
  task,
  context,
  onNewTask,
  onToggleView,
  onOpenSettings,
}: {
  view: PanelView;
  taskId: string | null;
  title: string;
  /** The conversation on screen, once loaded; null in the other views. */
  task: AgentTask | null;
  /** That conversation's context state; null with no conversation. */
  context: TaskContextState | null;
  onNewTask: () => void;
  onToggleView: (view: 'history' | 'apps') => void;
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation('panel');
  const { t: tApps } = useTranslation('apps');
  const controls = useConversationControls();
  const find = task && controls?.taskId === task.id ? controls.openFind : null;
  const slot = useSlotItems('panelHeader');
  const cap = useSyncExternalStore(subscribeWidth, inlineCap);
  const folded = pluginItems(slot).slice(cap);
  /** The built-ins by slot name, each null where it does not apply. */
  const builtins: Record<string, ReactNode> = {
    find: find && (
      <HintButton
        label={t('header.find')}
        accelerator={FIND_ACCELERATOR}
        variant="glass-ghost"
        className="header-button"
        onClick={find}
      >
        <Search />
      </HintButton>
    ),
    apps: window.desktop?.apps && view !== 'task' && (
      <IconButton
        label={tApps('panel.label')}
        variant="glass-ghost"
        className="header-button"
        aria-pressed={view === 'apps'}
        onPointerEnter={() => preloadPanelView('apps')}
        onFocus={() => preloadPanelView('apps')}
        tooltipDismissOnClick
        onClick={() => onToggleView('apps')}
      >
        <AppWindow />
      </IconButton>
    ),
    history: (
      <IconButton
        label={t('header.tasks')}
        variant="glass-ghost"
        className="header-button"
        aria-pressed={view === 'history'}
        onPointerEnter={() => preloadPanelView('history')}
        onFocus={() => preloadPanelView('history')}
        tooltipDismissOnClick
        onClick={() => onToggleView('history')}
      >
        <History />
      </IconButton>
    ),
    settings: (
      <IconButton
        label={t('header.settings')}
        variant="glass-ghost"
        className="header-button"
        tooltipDismissOnClick
        onClick={onOpenSettings}
      >
        <Settings />
      </IconButton>
    ),
  };
  const entries = slot.flatMap((item) => {
    if (item.kind === 'builtin') {
      const control = builtins[item.name];
      return control ? [<Fragment key={item.key}>{control}</Fragment>] : [];
    }
    if (!folded.includes(item)) {
      return [
        <PluginEntryButton
          key={item.key}
          entry={item.entry}
          variant="glass-ghost"
          className="header-button"
          onClick={() => runEntry(item.command)}
        />,
      ];
    }
    return item === folded[0] ? [<FoldedPluginEntries key="folded" items={folded} />] : [];
  });
  return (
    <header className="panel-header">
      <IconButton
        label={t('header.newChat')}
        variant="glass-ghost"
        className="header-button panel-brand-button -mx-1"
        data-dev={import.meta.env.DEV || undefined}
        tooltipDismissOnClick
        onClick={onNewTask}
      >
        <span aria-hidden="true" className="panel-brand pointer-events-none shrink-0 bg-current" />
      </IconButton>
      <PanelTitle key={view === 'task' ? taskId : view} title={title} task={task} />
      <nav className="header-controls" aria-label={t('header.controlsLabel')}>
        <UpdateButton />
        <PhoneButton />
        {task && (
          <Suspense fallback={null}>
            <SessionMenu task={task} context={context} />
          </Suspense>
        )}
        {entries}
      </nav>
    </header>
  );
}

function subscribeWidth(listener: () => void) {
  const queries = INLINE_CAP_QUERIES.map((query) => window.matchMedia(query));
  for (const query of queries) query.addEventListener('change', listener);
  return () => {
    for (const query of queries) query.removeEventListener('change', listener);
  };
}

/** How many plugin entries the header shows inline at the panel's width. */
const inlineCap = () => inlinePluginCap(window.innerWidth);

/**
 * The `panelHeader` slot's plugin entries the header has no room for: up to three show inline from
 * 640px, two from 420px, and the rest (all of them in a narrower panel) sit in this one menu, so
 * the header's own controls keep their places and the title keeps its room.
 */
function FoldedPluginEntries({ items }: { items: readonly PluginItem[] }) {
  const { t } = useTranslation('panel');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          label={t('header.pluginEntries')}
          variant="glass-ghost"
          className="header-button"
          tooltip={false}
        >
          <Blocks />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end">
        <PluginMenuItems items={items} onRun={runEntry} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
