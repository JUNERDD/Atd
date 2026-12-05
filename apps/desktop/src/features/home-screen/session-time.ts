import { useEffect, useState } from 'react';
import type { TFunction } from 'i18next';
import type { RunStatus } from '../../client/agent/task-schema';
import type { HomeSession } from './session-order';
import { endedBadly } from './session-order';

const MINUTE = 60_000;

/** The current time, renewed on each minute boundary: cards count minutes, never seconds. */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(
        () => {
          setNow(Date.now());
          schedule();
        },
        MINUTE - (Date.now() % MINUTE),
      );
    };
    schedule();
    return () => clearTimeout(timer);
  }, []);
  return now;
}

/** Runs a card times from their start; settled ones from when they ended. */
function settled(status: RunStatus): boolean {
  return status === 'completed' || endedBadly(status);
}

/**
 * When the card's time counts from, as stored: a working or waiting run from its start; a result
 * from when it ended, which is the task's last update (the status write that settled it bumps it).
 */
export function sessionSince({ task, run }: HomeSession): string {
  return settled(run.status) ? task.updatedAt : run.createdAt;
}

/**
 * The card's time, to the minute: how long the run has been going, or how long ago it ended.
 * Under a minute it reads "now"; a time that does not parse reads the same.
 */
export function sessionAge(session: HomeSession, now: number, t: TFunction<'tasks'>): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(sessionSince(session))) / MINUTE)) || 0;
  if (minutes < 1) return t('activeTasks.age.now');
  if (minutes < 60) return t('activeTasks.age.minutes', { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('activeTasks.age.hours', { hours, minutes: minutes % 60 });
  return t('activeTasks.age.days', { days: Math.floor(hours / 24) });
}

/**
 * The card's time as the moment it counts from, for its tooltip: when the run started, finished,
 * or otherwise ended. A moment before today names its date too.
 */
export function sessionMoment(
  session: HomeSession,
  now: number,
  t: TFunction<'tasks'>,
  language: string,
): string {
  const since = new Date(sessionSince(session));
  const today = new Date(now).toDateString() === since.toDateString();
  const time = since.toLocaleString(language, {
    ...(today ? {} : { month: 'short', day: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
  const status = session.run.status;
  if (status === 'completed') return t('activeTasks.at.finished', { time });
  if (endedBadly(status)) return t('activeTasks.at.ended', { time });
  return t('activeTasks.at.started', { time });
}
