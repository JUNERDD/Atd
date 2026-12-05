import { Value } from 'typebox/value';
import { AutomationTriggerSchema, type AutomationTrigger } from '@atd/agent-contracts';
import { ON_TIME_MS } from '../../automations/due.js';
import {
  processTimeZone,
  scheduleClock,
  scheduleProblem,
  type ScheduleClock,
} from '../../automations/schedule.js';

type ScheduleTrigger = Extract<AutomationTrigger, { kind: 'schedule' }>;

/**
 * A schedule trigger's `on.schedule` read as an automation schedule (`AutomationScheduleSchema`:
 * once, interval, daily, weekly, monthly or cron) with an optional `timezone` key beside it, this
 * Mac's zone when absent, as plugin automations read theirs (plugins/automations.ts). Null when
 * it is not one, or one the automation engine would not run (`scheduleProblem`).
 */
export function pluginSchedule(
  raw: Readonly<Record<string, unknown>>,
  now: number,
): ScheduleTrigger | null {
  const { timezone, ...schedule } = raw;
  const trigger = {
    kind: 'schedule',
    schedule,
    timezone: timezone === undefined ? processTimeZone() : timezone,
  };
  if (!Value.Check(AutomationTriggerSchema, trigger) || trigger.kind !== 'schedule') return null;
  return scheduleProblem(trigger, now, false) ? null : trigger;
}

/** One schedule trigger's clock and the occurrence it waits for next. */
export interface ScheduleCursor {
  clock: ScheduleClock;
  next: number | null;
}

/**
 * The cursor of a schedule trigger seen at `now`: its first occurrence after `now`. An interval
 * counts from `now`, the time the service first saw the trigger in its current form.
 */
export function startCursor(trigger: ScheduleTrigger, now: number): ScheduleCursor {
  const clock = scheduleClock(trigger.schedule, trigger.timezone, now);
  return { clock, next: clock.next(now) };
}

/**
 * Advances `cursor` at `now`: answers the occurrence that is due on time (within the automation
 * engine's on-time window), or null. Occurrences missed by more than that window (the Mac slept,
 * the service was busy) are skipped, not caught up: a trigger runs a function, and a burst of late
 * runs would be wrong for most of them. Either way the cursor moves past `now`.
 */
export function dueOccurrence(cursor: ScheduleCursor, now: number): number | null {
  const due = cursor.next;
  if (due === null || due > now) return null;
  cursor.next = cursor.clock.next(now);
  return now - due <= ON_TIME_MS ? due : null;
}
