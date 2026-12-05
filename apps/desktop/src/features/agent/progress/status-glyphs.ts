import {
  CircleCheck,
  CircleDashed,
  CircleSlash,
  CircleStop,
  CircleX,
  LoaderCircle,
  MessageCircleQuestion,
  ShieldAlert,
  type LucideIcon,
} from 'lucide-react';
import type { RunStatus } from '../../../client/agent/task-schema';

/**
 * The color of a state's tag (`Badge variant="status"`), by what the state asks of the reader:
 * amber waits on them, blue works, green and red settled well or badly, and gray is in passing or
 * ended without an outcome.
 */
export type StatusTone = 'amber' | 'blue' | 'green' | 'red' | 'gray';

interface StatusGlyphSpec {
  Icon: LucideIcon;
  className: string;
  label: string;
  word: string;
  tone: StatusTone;
  spin: boolean;
}

/**
 * A state as its row's leading glyph, in the Todos list's glyph style: the pill's HITL icons while
 * a request of it waits, a spinner while it runs, then its outcome. The subagent list and the side
 * chat list draw a state alike; `label` is the state's name in the `tasks` namespace, for the
 * accessible name, and `word` its short form, which the row shows under its name. A status tag
 * (the home's task cards) shows the glyph and `word` in `tone`, turning the glyph while `spin`.
 * The key order is the lists' order: what needs the reader first, then working, then settled.
 */
export const STATUS_GLYPHS = {
  approval: {
    Icon: ShieldAlert,
    className: '',
    label: 'permission.waitingApproval',
    word: 'statusList.approval',
    tone: 'amber',
    spin: false,
  },
  answer: {
    Icon: MessageCircleQuestion,
    className: '',
    label: 'permission.waitingAnswer',
    word: 'statusList.answer',
    tone: 'amber',
    spin: false,
  },
  running: {
    Icon: LoaderCircle,
    className: 'animate-spin',
    label: 'activity.running',
    word: 'statusList.running',
    tone: 'blue',
    spin: true,
  },
  starting: {
    Icon: CircleDashed,
    className: 'text-muted-foreground',
    label: 'statusList.starting',
    word: 'statusList.starting',
    tone: 'gray',
    spin: false,
  },
  stopping: {
    Icon: LoaderCircle,
    className: 'animate-spin text-muted-foreground',
    label: 'statusList.stopping',
    word: 'statusList.stopping',
    tone: 'gray',
    spin: true,
  },
  failed: {
    Icon: CircleX,
    className: 'text-destructive',
    label: 'activity.failed',
    word: 'statusList.failed',
    tone: 'red',
    spin: false,
  },
  interrupted: {
    Icon: CircleSlash,
    className: 'text-muted-foreground',
    label: 'activity.interrupted',
    word: 'statusList.interrupted',
    tone: 'gray',
    spin: false,
  },
  stopped: {
    Icon: CircleStop,
    className: 'text-muted-foreground',
    label: 'statusList.stopped',
    word: 'statusList.stopped',
    tone: 'gray',
    spin: false,
  },
  completed: {
    Icon: CircleCheck,
    className: 'text-muted-foreground',
    label: 'activity.completed',
    word: 'statusList.completed',
    tone: 'green',
    spin: false,
  },
} as const satisfies Record<string, StatusGlyphSpec>;
export type StatusGlyph = keyof typeof STATUS_GLYPHS;
export const STATUS_ORDER = Object.keys(STATUS_GLYPHS) as StatusGlyph[];

/**
 * A run status as its glyph: a cancelled queued run reads as stopped, and a run whose outcome was
 * lost (`unknown`) as interrupted.
 */
export function runStatusGlyph(status: RunStatus): StatusGlyph {
  switch (status) {
    case 'awaiting_confirmation':
      return 'approval';
    case 'awaiting_input':
      return 'answer';
    case 'queued':
      return 'starting';
    case 'running':
      return 'running';
    case 'stopping':
      return 'stopping';
    case 'stopped':
    case 'cancelled':
      return 'stopped';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'interrupted':
    case 'unknown':
      return 'interrupted';
  }
}
