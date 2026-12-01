import { useTranslation } from 'react-i18next';
import { Badge } from '@atd/ui/components/badge';
import { Button } from '@atd/ui/components/button';
import { cn } from '@atd/ui/lib/utils';
import type { TaskActivity } from '../../client/agent/bridge';
import { ItemContextMenu } from '../../components/item-menu';
import { ConversationTitle } from '../agent/conversation-title';
import { runStatusGlyph, STATUS_GLYPHS } from '../agent/progress/status-glyphs';
import { TaskMenuItems, TaskMoreMenu, type TaskMenuActions } from '../agent/task-menu/task-menu';
import { TaskOriginBadge } from '../agent/task-origin-badge';
import { sessionActivity } from './session-activity';
import { endedBadly, needsYou, type HomeSession } from './session-order';
import { sessionAge, sessionMoment, sessionSince } from './session-time';
import '../../components/open-row.css';
import './session-card.css';

/**
 * One task on the home. The whole card opens the task through one stretched button (`open-row`),
 * which the home's ↑/↓ walk finds by `data-home-nav`. Line one names the task, who started it,
 * and its time to the minute, with the More menu that a right-click opens too; line two tags its
 * status and says what it does, waits for, answered or failed on. A card that waits on the person
 * keeps the others' surface, its tag marking it, and offers Review, which opens the task at its
 * request; there is no approving from the list, since a decision needs the conversation's context.
 */
export function SessionCard({
  session,
  activity,
  now,
  actions,
  onOpen,
}: {
  session: HomeSession;
  activity: TaskActivity | undefined;
  now: number;
  actions: TaskMenuActions;
  onOpen: (taskId: string) => void;
}) {
  const { t, i18n } = useTranslation('tasks');
  const { task, run } = session;
  const glyph = STATUS_GLYPHS[runStatusGlyph(run.status)];
  const word = t(glyph.word);
  const doing = sessionActivity(session, activity, t);
  const waiting = needsYou(run.status);
  const open = () => onOpen(task.id);
  return (
    <ItemContextMenu menu={<TaskMenuItems task={task} actions={actions} />}>
      <li
        className="session-card open-row"
        data-waiting={waiting || undefined}
        data-failed={endedBadly(run.status) || undefined}
      >
        <button
          type="button"
          className="open-row-button"
          data-home-nav=""
          aria-label={
            doing
              ? t('activeTasks.openLabelActivity', {
                  title: task.title,
                  status: word,
                  activity: doing,
                })
              : t('activeTasks.openLabel', { title: task.title, status: word })
          }
          title={`${task.title}\n${sessionMoment(session, now, t, i18n.language)}`}
          onClick={open}
        />
        <div className="session-card-line">
          <span className="session-card-title">
            <ConversationTitle title={task.title} pending={task.titleGeneration === 'pending'} />
          </span>
          {task.origin && (
            <span className="session-card-origin">
              <TaskOriginBadge origin={task.origin} />
            </span>
          )}
          <time className="session-card-time" dateTime={sessionSince(session)}>
            {sessionAge(session, now, t)}
          </time>
          <TaskMoreMenu
            task={task}
            actions={actions}
            className="session-card-more"
            size="icon-xs"
          />
        </div>
        <div className="session-card-line">
          <Badge variant="status" tone={glyph.tone}>
            <glyph.Icon data-icon="inline-start" className={cn(glyph.spin && 'animate-spin')} />
            {word}
          </Badge>
          <span className="session-card-activity">{doing}</span>
          {waiting && (
            <Button variant="outline" size="xs" className="session-card-review" onClick={open}>
              {t('activeTasks.review')}
            </Button>
          )}
        </div>
      </li>
    </ItemContextMenu>
  );
}
