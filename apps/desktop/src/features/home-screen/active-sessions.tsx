import { useId, useState, type ReactElement } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Type } from 'typebox';
import { Button } from '@atd/ui/components/button';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import type { AgentSnapshot } from '../../client/agent/bridge';
import type { AgentTask } from '../../client/agent/task-schema';
import { showErrorToast } from '../../components/toast-store';
import { readPersistedRecord, usePersistRecord } from '../../lib/persisted-record';
import { useTaskActions } from '../agent/task-menu/use-task-actions';
import { SessionCard } from './session-card';
import { homeSessions, needsYou } from './session-order';
import { useMinuteClock } from './session-time';
import { useSessionAnnouncement } from './use-session-announcement';
import { useSessionOrder } from './use-session-order';
import './active-sessions.css';

const FOLD_PREFIX = 'activeTasks.';
const FOLD = { isEmpty: (folded: boolean) => !folded };

/** Whether the person folded the list away under its header; it stays so across launches. */
function useFolded(): [boolean, (folded: boolean) => void] {
  const [saved, setSaved] = useState(() => readPersistedRecord(FOLD_PREFIX, Type.Boolean(), FOLD));
  usePersistRecord(FOLD_PREFIX, saved, FOLD);
  return [saved['folded'] ?? false, (folded) => setSaved({ folded })];
}

/**
 * The home's tasks in progress: every task that works, waits on the person, or holds a result
 * they have not opened, as cards (`SessionCard`) under a header that folds them and counts those
 * that need the person. The cards scroll in a list capped at 56% of the welcome page, two columns
 * once it is wide enough, and hold their order while the person is on it. Nothing renders while
 * no task qualifies.
 */
export function ActiveSessions({
  tasks,
  activity,
  onOpen,
}: {
  tasks: AgentTask[];
  activity: AgentSnapshot['activity'];
  /** Opens the task; a request it waits on shows there by itself. */
  onOpen: (taskId: string) => void;
}): ReactElement | null {
  const { t } = useTranslation('tasks');
  const sessions = homeSessions(tasks);
  const { ordered, listRef } = useSessionOrder(sessions);
  const now = useMinuteClock();
  const [folded, setFolded] = useFolded();
  const listId = useId();
  const { actions, dialogs } = useTaskActions(showErrorToast);
  const announcement = useSessionAnnouncement(
    tasks,
    new Set(sessions.map((session) => session.task.id)),
  );
  // A dialog whose task just left the list keeps its exit; it renders in a portal, not here.
  if (!sessions.length) return dialogs ? <>{dialogs}</> : null;
  const waiting = sessions.filter((session) => needsYou(session.run.status)).length;
  return (
    <section className="active-sessions" aria-label={t('activeTasks.label')}>
      <div className="active-sessions-head">
        <Button
          variant="ghost"
          size="xs"
          className="active-sessions-toggle"
          aria-expanded={!folded}
          aria-controls={folded ? undefined : listId}
          onClick={() => setFolded(!folded)}
        >
          <ChevronDown data-icon="inline-start" className="active-sessions-chevron" />
          {t('history.filter.active')}
          <span className="active-sessions-count">{sessions.length}</span>
        </Button>
        {waiting > 0 && <AttentionNote count={waiting} />}
      </div>
      {!folded && (
        <ScrollArea
          ref={listRef}
          className="active-sessions-scroll"
          viewportClassName="max-h-[inherit]"
          gutter="none"
          scrollShadow
        >
          <ul id={listId} className="active-sessions-list">
            {ordered.map((session) => (
              <SessionCard
                key={session.task.id}
                session={session}
                activity={activity[session.task.id]}
                now={now}
                actions={actions}
                onOpen={onOpen}
              />
            ))}
          </ul>
        </ScrollArea>
      )}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
      {dialogs}
    </section>
  );
}

/**
 * How many tasks wait on the person, after an amber dot; a narrow page shows only the number,
 * while the sentence stays the accessible text.
 */
function AttentionNote({ count }: { count: number }) {
  const { t } = useTranslation('tasks');
  const label = t('activeTasks.needYou', { count });
  return (
    <span className="active-sessions-attention" title={label}>
      <span className="active-sessions-dot" aria-hidden="true" />
      <span className="active-sessions-attention-label">{label}</span>
      <span className="active-sessions-attention-count" aria-hidden="true">
        {count}
      </span>
    </span>
  );
}
