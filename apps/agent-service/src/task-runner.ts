import path from 'node:path';
import {
  isTerminalStatus,
  rootExecutionId,
  type PermissionTier,
  type QueueState,
  type RunStatus,
  type TaskRun,
} from '@atd/agent-contracts';
import { AuditWriter } from './audit.js';
import type { CapabilityLayer } from './capabilities/index.js';
import type { PluginNotices } from './capabilities/modules/notifications.js';
import type { ShellHost } from './capabilities/shell-host.js';
import type { SpokenTurnStore } from './commands/spoken-turn.js';
import {
  compactRefused,
  createCompactionState,
  NOTHING_TO_COMPACT,
  startManualCompaction,
} from './compaction/manual.js';
import type { ComputerRuntime } from './computer/runtime.js';
import type { ConfirmStore } from './confirms.js';
import type { EventLog } from './event-log.js';
import type { RunFolders } from './folders/material.js';
import { createReviewer } from './harness/auto-review.js';
import type { CallReviewStore } from './harness/call-review.js';
import type { Ledger } from './ledger.js';
import type { LiveState } from './live-state.js';
import type { Logger } from './logging.js';
import type { RunAttachment, SessionFactoryDeps } from './pi-session.js';
import { compactInstructions } from './plugins/hooks/compact-before.js';
import type { PluginRuntimes } from './plugins/runtime/index.js';
import { executeTaskRun } from './run-execute.js';
import { NO_RUN_MATERIAL, type RunMaterial } from './run-material.js';
import { LiveSlot } from './session-release.js';
import type { ServicePaths } from './storage.js';
import { abortSubagentsForTask, disposeSubagentsForTask } from './subagents/index.js';
import type { RunAcceptance } from './tasks/accept-run.js';
import type { NextStepJobs } from './tasks/next-steps.js';
import { writeRunStatus } from './tasks/run-status.js';
import { TaskQueue } from './tasks/task-queue.js';

export interface RunnerContext {
  ledger: Ledger;
  events: EventLog;
  confirms: ConfirmStore;
  /** The shell modules' task calls in flight, listed in each task's summary. */
  shellHost: ShellHost;
  capabilityLayer: CapabilityLayer;
  /** Computer use: targets, action facts and the host coordinator (computer/runtime.ts). */
  computer: ComputerRuntime;
  paths: ServicePaths;
  log: Logger;
  tier: PermissionTier;
  nextSteps: NextStepJobs;
  /** Warmed for a run while it is prepared, and held until it ends (plugins/runtime). */
  runtimes: PluginRuntimes;
  /** Plugin notices; the service queues one when it pauses a plugin's hooks (plugins/hooks). */
  notices: Pick<PluginNotices, 'hooksPaused'>;
  /** Service-scoped voice-call draft review and click-approval tracker. */
  callReviews: CallReviewStore;
  /** Service-scoped live spoken-call turn, sequence, and navigation coordinator. */
  spoken: SpokenTurnStore;
}

/**
 * One Node runner per parent task. Owns per-task session lifecycle, ledger status,
 * compaction, abort, and audit; active run execution lives in run-execute.ts, material
 * and session preparation in run-prepare.ts, and Pi session assembly in pi-session.ts.
 */
export class TaskRunner {
  /** The live session; a release serializes against reopening it (session-release.ts). */
  private readonly slot = new LiveSlot();
  private currentRunId = '';
  private material: RunMaterial = NO_RUN_MATERIAL;
  private runAbort = new AbortController();
  /** The task was deleted (`discard`); its sessions read memory off from then on. */
  private deleted = false;
  /** A manual compaction of the idle session runs; runs wait for it. */
  private compacting = false;
  private audit: AuditWriter | null = null;
  private readonly grants = new Set<string>();
  /** Wiring for every Pi session this runner builds; accessors read the current run. */
  private readonly session: SessionFactoryDeps;
  /** What the user queued for the active run, until a run delivers it (tasks/task-queue.ts). */
  readonly pending: TaskQueue;

  constructor(
    private readonly ctx: RunnerContext,
    readonly taskId: string,
    private readonly acceptance: RunAcceptance,
  ) {
    this.session = {
      ctx,
      taskId,
      currentRunId: () => this.currentRunId,
      currentMaterial: () => this.material,
      executionId: () => this.executionId(),
      grants: this.grants,
      review: createReviewer({
        source: () => {
          const live = this.slot.live;
          if (!live) return null;
          const model = live.session.model ?? live.runModel.model;
          return { models: live.runModel.models, model, branch: () => live.manager.getBranch() };
        },
        runId: () => this.currentRunId,
        cwd: path.join(ctx.paths.tasksDir, taskId, 'output'),
        dataDir: ctx.paths.root,
        log: ctx.log,
      }),
      audit: (entry) => this.audit?.append(entry),
      setStatus: (runId, status) => {
        void this.setStatus(runId, status, '').catch(() => undefined);
      },
      stopRequested: () => this.runAbort.signal.aborted,
      runSignal: () => this.runAbort.signal,
      deleted: () => this.deleted,
    };
    this.pending = new TaskQueue({
      task: () => ctx.ledger.task(taskId),
      live: () => this.slot.live,
      stopped: () => this.runAbort.signal.aborted,
      interject: (undelivered) => ctx.confirms.interject(taskId, undelivered),
      publish: (queue) =>
        ctx.events.publish({
          taskId,
          runId: this.currentRunId,
          executionId: this.executionId(),
          type: 'queue.update',
          data: queue,
        }),
    });
  }

  executionId(): string {
    return rootExecutionId(this.currentRunId || 'pending');
  }

  isLive(): boolean {
    return this.slot.live !== null;
  }

  /** A release is still shutting the live session down; nothing reopens it until that ends. */
  isReleasing(): boolean {
    return this.slot.releasing;
  }

  /** The live session; null while the task has none, when its views read the session file. */
  liveState(): LiveState | null {
    return this.slot.live;
  }

  isCompacting(): boolean {
    return this.compacting;
  }

  /**
   * Compacts the idle task's context now, on its live session or, without one, a session opened
   * for it on the latest run (compaction/manual.ts); see `startManualCompaction`. The caller
   * refuses while a run is active and holds new runs until it ends.
   */
  async compact(instructions: string | undefined): Promise<{ done: Promise<void> }> {
    if (this.compacting)
      throw compactRefused('already_compacting', 'The context is already being compacted.');
    const task = this.ctx.ledger.task(this.taskId);
    const run = task.runs.at(-1);
    if (!run || !(this.slot.live || task.sessionFile))
      throw compactRefused('nothing_to_compact', NOTHING_TO_COMPACT);
    // Events of a compaction outside a run belong to the task's latest run.
    this.currentRunId ||= run.id;
    this.compacting = true;
    return startManualCompaction({
      live: async () => {
        await this.slot.settled();
        return this.slot.live ?? this.slot.hold(await createCompactionState(this.session, run));
      },
      instructions: (live) => compactInstructions(this.session, live, instructions),
      onEnd: () => {
        this.compacting = false;
      },
    });
  }

  /** Executes one accepted run to a terminal ledger state; a failed folder read fails it. */
  execute(run: TaskRun, attachments: RunAttachment[], folders: RunFolders): Promise<void> {
    return executeTaskRun(
      {
        ctx: this.ctx,
        acceptance: this.acceptance,
        taskId: this.taskId,
        slot: this.slot,
        session: this.session,
        pending: this.pending,
        getMaterial: () => this.material,
        setMaterial: (material) => {
          this.material = material;
        },
        beginRun: (runId, audit) => {
          this.currentRunId = runId;
          this.runAbort = new AbortController();
          this.audit = audit;
          return this.runAbort.signal;
        },
        flushAudit: async () => {
          await this.audit?.flush();
        },
        isStopping: (runId) => this.isStopping(runId),
        setStatus: (runId, status, error, answer) => this.setStatus(runId, status, error, answer),
      },
      run,
      attachments,
      folders,
    );
  }

  /** Stops the run and returns the queued messages it withdrew, undelivered. */
  async abort(runId: string): Promise<QueueState> {
    let unsent: QueueState = { steering: [], followUp: [] };
    if (this.currentRunId === runId) {
      this.runAbort.abort();
      unsent = this.pending.withdraw();
      await abortSubagentsForTask(this.taskId);
    }
    // Run-scoped requests can outlive the task's live session.
    await this.ctx.confirms.cancelRun(this.taskId, runId);
    // Before the session's abort: the host is told to stop first, so the computer call that the
    // abort unblocks waits for the host's terminal reply instead of guessing.
    await this.ctx.computer.cancelRun(this.taskId, runId, 'stopped');
    // The next run can reuse this session while the previous host clean-up is still pending.
    if (this.currentRunId === runId) await this.slot.live?.session.abort();
    return unsent;
  }

  /** Releases the idle session; reopening resumes from the same session file. */
  release(): Promise<void> {
    return this.slot.close('new');
  }

  /** Shuts the session down, after any release in flight, and drops the task's subagent state. */
  async dispose(): Promise<void> {
    await this.slot.close('quit');
    disposeSubagentsForTask(this.taskId);
    await this.audit?.flush();
  }

  /**
   * Disposes the runner of a deleted task. Marked first, so the closing session's memory already
   * reads off: its learner starts no shutdown review and aborts running ones at once, and the
   * store refuses what a review still commits (harness/memory-extension.ts).
   */
  async discard(): Promise<void> {
    this.deleted = true;
    await this.dispose();
  }

  /** Stop was requested for the run. */
  private isStopping(runId: string): boolean {
    const { status } = this.ctx.ledger.run(this.taskId, runId);
    return status === 'stopping' || status === 'cancelled' || this.runAbort.signal.aborted;
  }

  /** `answer` is the run's final answer when it completed (`writeRunStatus`). */
  private async setStatus(runId: string, status: RunStatus, error: string, answer = '') {
    // The run's audit is complete before anyone hears it ended (audit.ts): the automation engine
    // reads its unattended declines and writes then (unattended.ts).
    if (isTerminalStatus(status)) await this.audit?.flush();
    await writeRunStatus(this.ctx, this.taskId, { runId, status, error, answer });
  }
}
