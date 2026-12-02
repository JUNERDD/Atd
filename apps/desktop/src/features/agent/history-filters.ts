import { isCaptureSnapshot, isChromeSnapshot, type TaskSearchQuery } from '@atd/agent-contracts';
import type { AgentTask } from '../../client/agent/task-schema';
import { originGroupOf, statusGroupOf, type HistoryView } from './history-view';

/**
 * The tabs under the history's search. Command runs, captures and browser extension tasks (`chrome`)
 * each have their own tab, and All leaves them out unless the view shows them there; the other tabs
 * independently select pinned, active, failed, or automated tasks.
 */
export const HISTORY_FILTERS = [
  'all',
  'pinned',
  'active',
  'failed',
  'commands',
  'captures',
  'chrome',
  'automated',
] as const;
export type HistoryFilter = (typeof HISTORY_FILTERS)[number];

/** The first run fixes the task's category, including legacy snapshots that kept the command. */
export function isCommandTask(task: AgentTask): boolean {
  const snapshot = task.runs[0]?.snapshot;
  return snapshot !== undefined && (snapshot.fromCommand === true || snapshot.command !== null);
}

/** Follow-up messages do not change a task's original capture category. */
export function isCaptureTask(task: AgentTask): boolean {
  const snapshot = task.runs[0]?.snapshot;
  return snapshot !== undefined && isCaptureSnapshot(snapshot);
}

/** A task the person started from Atd for Chrome, including the follow-ups sent from the panel. */
export function isChromeTask(task: AgentTask): boolean {
  const snapshot = task.runs[0]?.snapshot;
  return snapshot !== undefined && isChromeSnapshot(snapshot);
}

/** The categories with a tab of their own, named as their tabs and search scopes are. */
const CATEGORIES = ['commands', 'captures', 'chrome'] as const;
type Category = (typeof CATEGORIES)[number];

/** The view preferences that show a category's tasks in All as well. */
type ShownInAll = Extract<keyof HistoryView, `show${string}TasksInAll`>;
export type AllVisibility = Pick<HistoryView, ShownInAll>;

const CATEGORY: Record<Category, { has: (task: AgentTask) => boolean; shownInAll: ShownInAll }> = {
  commands: { has: isCommandTask, shownInAll: 'showCommandTasksInAll' },
  captures: { has: isCaptureTask, shownInAll: 'showCaptureTasksInAll' },
  chrome: { has: isChromeTask, shownInAll: 'showChromeTasksInAll' },
};

/**
 * Whether the tab lists the task. All lists a task of a category only while the view shows that
 * category there; a task in several categories shows while any of them is shown.
 */
export function matchesFilter(
  task: AgentTask,
  filter: HistoryFilter,
  visibility: AllVisibility = {},
): boolean {
  switch (filter) {
    case 'all': {
      const categories = CATEGORIES.filter((category) => CATEGORY[category].has(task));
      return (
        !categories.length ||
        categories.some((category) => visibility[CATEGORY[category].shownInAll] === true)
      );
    }
    case 'pinned':
      return task.pinned === true;
    case 'active': {
      const status = statusGroupOf(task);
      return status === 'needsInput' || status === 'inProgress';
    }
    case 'failed':
      return statusGroupOf(task) === 'failed';
    case 'commands':
    case 'captures':
    case 'chrome':
      return CATEGORY[filter].has(task);
    case 'automated':
      return originGroupOf(task) !== 'personal';
  }
}

/** The conversation search's scope for each category (`TaskSearchQuery`). */
export type HistorySearchScope = Required<Pick<TaskSearchQuery, Category>>;

/**
 * The scopes that search what the tab lists: a category's own tab searches only its tasks, All
 * leaves out the categories the view keeps out of it, and the other tabs search every task.
 */
export function searchScope(filter: HistoryFilter, visibility: AllVisibility): HistorySearchScope {
  const scopeOf = (category: Category): HistorySearchScope[Category] => {
    if (filter === category) return 'only';
    if (filter === 'all' && visibility[CATEGORY[category].shownInAll] !== true) return 'exclude';
    return 'all';
  };
  return {
    commands: scopeOf('commands'),
    captures: scopeOf('captures'),
    chrome: scopeOf('chrome'),
  };
}
