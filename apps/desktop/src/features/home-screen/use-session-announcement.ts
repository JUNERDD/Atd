import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AgentTask, RunStatus } from '../../client/agent/task-schema';
import { needsYou } from './session-order';

type Statuses = ReadonlyMap<string, RunStatus>;

function statusesOf(tasks: readonly AgentTask[]): Statuses {
  const statuses = new Map<string, RunStatus>();
  for (const task of tasks) {
    const status = task.runs.at(-1)?.status;
    if (status) statuses.set(task.id, status);
  }
  return statuses;
}

function sameStatuses(a: Statuses, b: Statuses): boolean {
  if (a.size !== b.size) return false;
  for (const [id, status] of a) if (b.get(id) !== status) return false;
  return true;
}

/**
 * What the list's polite live region says: once for each listed task that has newly come to need
 * the person, or newly failed, since the list last saw it. What the list showed when it mounted
 * is not news, and neither is a request that follows another one.
 */
export function useSessionAnnouncement(
  tasks: readonly AgentTask[],
  listed: ReadonlySet<string>,
): string {
  const { t } = useTranslation('tasks');
  const [seen, setSeen] = useState(() => statusesOf(tasks));
  const [announcement, setAnnouncement] = useState('');
  const statuses = statusesOf(tasks);
  if (!sameStatuses(seen, statuses)) {
    const news: string[] = [];
    for (const task of tasks) {
      const before = seen.get(task.id);
      const status = statuses.get(task.id);
      if (!before || !status || before === status || !listed.has(task.id)) continue;
      if (needsYou(status) && !needsYou(before))
        news.push(t('activeTasks.announce.attention', { title: task.title }));
      else if (status === 'failed')
        news.push(t('activeTasks.announce.failed', { title: task.title }));
    }
    setSeen(statuses);
    if (news.length) setAnnouncement(news.join(' '));
  }
  return announcement;
}
