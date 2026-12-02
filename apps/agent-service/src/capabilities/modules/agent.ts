import { randomUUID } from 'node:crypto';
import { Compile } from 'typebox/compile';
import {
  RunStatusDataSchema,
  snapshotToolsFor,
  type AgentRunChunk,
  type AgentRunInput,
  type AgentRunOutput,
  type RunStatus,
  type ServiceEvent,
  type TaskOrigin,
} from '@atd/agent-contracts';
import type { EventLog } from '../../event-log.js';
import type { Ledger } from '../../ledger.js';
import type { RunnerManager } from '../../runner-manager.js';
import { skillProfilePaths, ensureSkillProfile } from '../../skills/profile.js';
import { stageTaskSkills } from '../../skills/staging.js';
import type { ServicePaths } from '../../storage.js';

const RunStatusValidator = Compile(RunStatusDataSchema);
const FINISHED: ReadonlySet<RunStatus> = new Set([
  'stopped',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
  'unknown',
]);

export interface AgentRunDeps {
  paths: ServicePaths;
  ledger: Ledger;
  manager: RunnerManager;
  events: EventLog;
}

/** A transcript block's fields this projection reads; blocks arrive as untrusted JSON. */
function blockField(block: unknown, name: string): unknown {
  return typeof block === 'object' && block !== null ? Reflect.get(block, name) : undefined;
}

/**
 * The most UTF-16 code units one text chunk carries. A streamed chunk may hold at most 256 KiB of
 * JSON (`streamingCapabilityLimits`), and one code unit serializes to at most 6 bytes (`\uXXXX`),
 * so 40,000 units stay under it with room for the chunk's own fields.
 */
const MAX_DELTA_UNITS = 40_000;

/** `delta` in pieces a chunk can carry, never splitting a surrogate pair. */
export function deltaPieces(delta: string): string[] {
  const pieces: string[] = [];
  for (let start = 0; start < delta.length;) {
    let end = Math.min(start + MAX_DELTA_UNITS, delta.length);
    const last = delta.charCodeAt(end - 1);
    if (end < delta.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    pieces.push(delta.slice(start, end));
    start = end;
  }
  return pieces;
}

const TOOL_STATUS: Record<string, 'running' | 'completed' | 'failed'> = {
  running: 'running',
  completed: 'completed',
  failed: 'failed',
  declined: 'failed',
  interrupted: 'failed',
};

/**
 * `agent.run`: a new background task with the caller's `origin`, submitted like any other through
 * `RunnerManager.submit`, so its tools pass the same gate at the task's tier and its confirms
 * show in the panel, and the user finds it in history. The origin is what marks the run as
 * background inference and names who started it, so every caller must have one: apps pass
 * `{ kind: 'app', appId }`, plugins `{ kind: 'plugin', pluginId }` (agent-module.ts). `skills`
 * are staged for its run the way the composer stages them. Run status, tool progress and answer
 * text stream as chunks, a long text delta split to fit a chunk (`deltaPieces`); aborting (the
 * caller cancelled, or stopped) cancels the run.
 */
export async function agentRun(
  deps: AgentRunDeps,
  origin: TaskOrigin,
  input: AgentRunInput,
  signal: AbortSignal,
  onChunk: (chunk: AgentRunChunk) => void,
): Promise<AgentRunOutput> {
  signal.throwIfAborted();
  const taskId = randomUUID();
  let runId = '';
  const texts = new Map<string, string>();
  const tools = new Map<string, string>();
  let settle: (status: RunStatus) => void = () => undefined;
  const finished = new Promise<RunStatus>((resolve) => {
    settle = resolve;
  });
  const onEvent = (event: ServiceEvent) => {
    if (event.taskId !== taskId || (runId && event.runId !== runId)) return;
    if (event.type === 'run.status' && RunStatusValidator.Check(event.data)) {
      onChunk({ type: 'status', status: event.data.status });
      if (FINISHED.has(event.data.status)) settle(event.data.status);
    } else if (event.type === 'transcript.patch') {
      const blocks: unknown = blockField(event.data, 'blocks');
      for (const block of Array.isArray(blocks) ? blocks : []) project(block);
    }
  };
  const project = (block: unknown) => {
    const id = blockField(block, 'id');
    const kind = blockField(block, 'kind');
    if (typeof id !== 'string') return;
    if (kind === 'assistant') {
      const text = blockField(block, 'text');
      if (typeof text !== 'string') return;
      const previous = texts.get(id) ?? '';
      texts.set(id, text);
      if (text.length > previous.length && text.startsWith(previous))
        for (const delta of deltaPieces(text.slice(previous.length)))
          onChunk({ type: 'text', delta });
    } else if (kind === 'tool') {
      const name = blockField(block, 'name');
      const status = TOOL_STATUS[String(blockField(block, 'status'))];
      if (typeof name !== 'string' || !status || tools.get(id) === status) return;
      tools.set(id, status);
      onChunk({ type: 'tool', name: name.slice(0, 128), status });
    }
  };
  const unsubscribe = deps.events.onPublish(onEvent);
  try {
    runId = (await submitPrompt(deps, { taskId, origin, input })).runId;
    const cancel = () =>
      void deps.manager
        .cancel(taskId, runId)
        .catch(() => undefined)
        // A run cancelled before it started publishes no further status.
        .finally(() => settle('cancelled'));
    signal.addEventListener('abort', cancel, { once: true });
    const current = deps.ledger.run(taskId, runId).status;
    if (FINISHED.has(current)) settle(current);
    const status = await finished.finally(() => signal.removeEventListener('abort', cancel));
    signal.throwIfAborted();
    const answer = [...texts.values()].filter((text) => text.trim()).at(-1) ?? '';
    return { taskId, runId, status, text: answer };
  } finally {
    unsubscribe();
  }
}

/**
 * Submits a caller's prompt as a run: of a new task `taskId` started by `origin` (its skills
 * staged for the run the way the composer stages them), or, without `origin`, a follow-up run of
 * the existing task `taskId`. Acceptance records the source and inference purpose before dispatch
 * can start the run. Answers the task and run it started.
 */
export async function submitPrompt(
  deps: Pick<AgentRunDeps, 'paths' | 'manager'>,
  request: {
    taskId: string;
    origin?: TaskOrigin;
    input: Pick<AgentRunInput, 'prompt' | 'tools' | 'skills'>;
  },
): Promise<{ taskId: string; runId: string }> {
  const { taskId, origin, input } = request;
  if (input.skills?.length) {
    const profile = skillProfilePaths(deps.paths.root, deps.paths.agentDir);
    await ensureSkillProfile(profile);
    await stageTaskSkills(
      profile,
      taskId,
      input.skills.map((name) => ({ name })),
    );
  }
  const accepted = await deps.manager.submit(
    {
      operationId: randomUUID(),
      taskId,
      input: {
        text: input.prompt,
        source: 'manual',
        capturedAt: new Date().toISOString(),
        selection: '',
        clipboard: '',
        files: [],
        arguments: {},
        // Plain text: a caller's prompt never turns into skill chips.
        chips: [],
        folders: [],
      },
      ...(input.tools ? { tools: snapshotToolsFor(input.tools) } : {}),
    },
    origin ? { origin } : {},
  );
  return { taskId, runId: accepted.runId };
}
