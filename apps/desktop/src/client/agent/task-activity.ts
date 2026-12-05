import type { ServiceEvent } from '@atd/agent-contracts';
import type { PermissionRequest } from './permission-schema';
import type { CachedTask } from './service-tasks';
import type { RunStatus } from './task-schema';

/**
 * What a task card shows under a task's title while its run works or waits
 * (`AgentSnapshot.activity`).
 */
export interface TaskActivity {
  /** The oldest pending request of the task: a confirmation's title or an input's question. */
  request: { kind: 'confirmation' | 'input'; title: string } | null;
  /** The latest live step of the task's running run, seen by this page since it loaded. */
  step:
    | { kind: 'tool'; tool: string; args: Record<string, unknown> }
    | { kind: 'reply'; text: string }
    | null;
}

type TaskStep = NonNullable<TaskActivity['step']>;
type Activity = Readonly<Record<string, TaskActivity>>;

/** The run statuses whose step shows; a run in any other settled or stopping status forgets it. */
const STEP_STATUSES: ReadonlySet<RunStatus> = new Set([
  'running',
  'awaiting_input',
  'awaiting_confirmation',
]);
/** The longest reply step, in UTF-16 units. */
const REPLY_CHARS = 200;
/**
 * A changed step republishes the task list at most this often, as the service's step board
 * reports a growing reply: a streaming answer would otherwise republish it per token.
 */
const STEP_INTERVAL_MS = 100;
const NO_ACTIVITY: Activity = Object.freeze({});

/** One candidate block of a run's step, ordered by when the page first saw the block. */
interface Candidate {
  id: string;
  order: number;
  step: TaskStep;
}

/** What the page has seen of a task's latest run: its latest tool call and its latest text. */
interface RunTrack {
  runId: string;
  /** The order each block of the run was first seen in, so updating an older block never wins. */
  orders: Map<string, number>;
  tool: Candidate | null;
  reply: Candidate | null;
}

/**
 * Builds `AgentSnapshot.activity` from what the page already receives. Requests come from the
 * cached summaries; steps from the root `transcript.patch` events of every task, loaded or not,
 * so a step is unknown until the run's next patch after the page loads. A run's step is its tool
 * call or text block the page saw appear last; it shows while the run works or waits and is
 * forgotten once the run settles or stops.
 */
export class TaskActivityTracker {
  private readonly runs = new Map<string, RunTrack>();
  private last: Activity = NO_ACTIVITY;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Follows one stream event of cached task `task`. A changed step calls `changed` once, at most
   * every `STEP_INTERVAL_MS`; other task changes publish through the task cache as before.
   */
  follow(task: CachedTask, event: ServiceEvent, changed: () => void): void {
    if (event.type !== 'transcript.patch' || !event.runId || !isRecord(event.data)) return;
    // A patch that lands after its run settled or stopped starts no step.
    if (forgets(task.task.runs.find((run) => run.id === event.runId)?.status)) return;
    const before = stepOf(this.runs.get(event.taskId));
    const track = this.patch(event.taskId, event.runId, event.data);
    if (sameStep(before, stepOf(track))) return;
    this.timer ??= setTimeout(() => {
      this.timer = null;
      changed();
    }, STEP_INTERVAL_MS);
  }

  /**
   * The activity of every cached task with something to show, reusing the previous record and its
   * entries while they are unchanged, so a snapshot that changed nothing here keeps its identity.
   */
  snapshot(entries: ReadonlyMap<string, CachedTask>): Activity {
    for (const [taskId, track] of this.runs) {
      const entry = entries.get(taskId);
      if (!entry || forgets(entry.task.runs.find((run) => run.id === track.runId)?.status))
        this.runs.delete(taskId);
    }
    const next: Record<string, TaskActivity> = {};
    let same = true;
    for (const [taskId, entry] of entries) {
      const latest = entry.task.runs.at(-1);
      const track = this.runs.get(taskId);
      const step =
        latest && track?.runId === latest.id && STEP_STATUSES.has(latest.status)
          ? stepOf(track)
          : null;
      const request = oldestRequest(entry.requests);
      if (!request && !step) continue;
      const previous = this.last[taskId];
      const reuse =
        previous !== undefined && sameRequest(previous.request, request) && previous.step === step;
      next[taskId] = reuse ? previous : { request, step };
      same &&= reuse;
    }
    if (same && Object.keys(next).length === Object.keys(this.last).length) return this.last;
    this.last = next;
    return next;
  }

  /** Applies one patch's blocks of run `runId`; a snapshot patch replaces what the run had. */
  private patch(
    taskId: string,
    runId: string,
    data: Record<string, unknown>,
  ): RunTrack | undefined {
    let track = this.runs.get(taskId);
    // A reload carries no blocks: the last known step stays.
    if (data['reload'] === true) return track;
    if (!track || track.runId !== runId || data['snapshot'] === true) {
      track = { runId, orders: new Map(), tool: null, reply: null };
      this.runs.set(taskId, track);
    }
    if (Array.isArray(data['removed']))
      for (const id of data['removed']) {
        if (track.tool?.id === id) track.tool = null;
        if (track.reply?.id === id) track.reply = null;
      }
    if (Array.isArray(data['blocks']))
      for (const block of data['blocks'])
        if (isRecord(block) && typeof block['id'] === 'string' && block['runId'] === runId)
          see(track, block['id'], block);
    return track;
  }
}

/** Takes `block` as the run's latest tool call or text when the page saw it appear last. */
function see(track: RunTrack, id: string, block: Record<string, unknown>) {
  const step = blockStep(block);
  if (!step) return;
  let order = track.orders.get(id);
  if (order === undefined) track.orders.set(id, (order = track.orders.size));
  const slot = step.kind === 'tool' ? 'tool' : 'reply';
  const current = track[slot];
  if (current && current.order > order) return;
  // An unchanged step keeps its object, so the snapshot's entry keeps its identity too.
  track[slot] = { id, order, step: current && sameStep(current.step, step) ? current.step : step };
}

/** A block's step: a tool call, or the last line of an assistant block with text. */
function blockStep(block: Record<string, unknown>): TaskStep | null {
  if (block['kind'] === 'tool' && typeof block['name'] === 'string') {
    const args = isRecord(block['args']) ? block['args'] : {};
    return { kind: 'tool', tool: block['name'], args };
  }
  if (block['kind'] !== 'assistant' || typeof block['text'] !== 'string') return null;
  const text = lastLine(block['text']);
  return text ? { kind: 'reply', text } : null;
}

/** The last non-empty line of `text`, trimmed and cut to `REPLY_CHARS` without splitting a pair. */
function lastLine(text: string): string {
  const lines = text.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = (lines[index] ?? '').trim();
    if (!line) continue;
    if (line.length <= REPLY_CHARS) return line;
    const code = line.charCodeAt(REPLY_CHARS - 1);
    return line.slice(0, code >= 0xd800 && code <= 0xdbff ? REPLY_CHARS - 1 : REPLY_CHARS);
  }
  return '';
}

/**
 * A run in `status` has no step to keep: it settled or is stopping. A queued run keeps one, in
 * case its first patch overtook its status; an unknown run (not in the summary yet) too.
 */
function forgets(status: RunStatus | undefined): boolean {
  return status !== undefined && status !== 'queued' && !STEP_STATUSES.has(status);
}

function stepOf(track: RunTrack | undefined): TaskStep | null {
  if (!track) return null;
  const { tool, reply } = track;
  if (!tool || !reply) return (tool ?? reply)?.step ?? null;
  return tool.order > reply.order ? tool.step : reply.step;
}

function oldestRequest(requests: readonly PermissionRequest[]): TaskActivity['request'] {
  const [request] = requests;
  return request ? { kind: request.kind, title: request.title } : null;
}

function sameRequest(a: TaskActivity['request'], b: TaskActivity['request']): boolean {
  return a === b || (a !== null && b !== null && a.kind === b.kind && a.title === b.title);
}

/** Steps that show the same: the same tool with equal arguments, or the same text. */
function sameStep(a: TaskStep | null, b: TaskStep | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.kind === 'reply') return b.kind === 'reply' && a.text === b.text;
  return b.kind === 'tool' && a.tool === b.tool && sameJson(a.args, b.args);
}

/**
 * Equal JSON values. Each patch parses its blocks afresh, so a tool call whose status or output
 * changed carries equal but new argument objects.
 */
function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a))
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameJson(item, b[index]))
    );
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
