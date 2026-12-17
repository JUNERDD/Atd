import { finalRunAnswer, VOICE_CALL_TOOL, type RunReference } from '@atd/agent-contracts';
import type { CallReviewStore } from '../harness/call-review.js';
import { confirmedTakeaway, publicTakeaway } from './spoken-brief.js';
import { freezeAgentReturn, returnToAgent } from './spoken-continuation.js';
import { discoverSpokenCommands, type TurnContext } from './spoken-discover.js';
import { haltAfter, handOff, type Execution, type Sequence } from './spoken-handoff.js';
import { SpokenNavigationStore } from './spoken-navigation.js';
import { planSpokenCommands, type PendingFields } from './spoken-plan.js';

export type SpokenExecutionDeps = Execution & {
  rootReferences: () => readonly RunReference[];
};

/** Service-scoped coordinator of active spoken-call turns, queued command sequences, and navigations. */
export class SpokenTurnStore {
  private readonly running = new Map<string, { taskId: string; execution: SpokenExecution }>();
  private readonly continued = new Map<string, { taskId: string; sequence: Sequence }>();
  readonly navigations = new SpokenNavigationStore();

  constructor(private readonly reviews: CallReviewStore) {}

  execution(runId: string): SpokenExecution | undefined {
    return this.running.get(runId)?.execution;
  }

  enter(deps: SpokenExecutionDeps): SpokenExecution | undefined {
    const { run, taskId } = deps;
    if (run.voice?.kind !== 'call') return undefined;
    const prior = this.continued.get(run.id);
    this.continued.delete(run.id);
    this.reviews.begin(taskId, run.id, !run.voiceStep, !!run.voiceContinuation);
    const execution = new SpokenExecution(
      deps,
      this.reviews,
      (nextRunId, sequence) => {
        // Stop or task cleanup can cancel and discard the accepted handoff before `handOff()` resumes.
        if (this.running.get(run.id)?.execution !== execution) return;
        const next = deps.ledger.data.tasks
          .find((item) => item.id === taskId)
          ?.runs.find((item) => item.id === nextRunId);
        if (next?.status === 'queued') this.continued.set(nextRunId, { taskId, sequence });
      },
      prior?.sequence,
    );
    this.running.set(run.id, { taskId, execution });
    return execution;
  }

  leave(runId: string): void {
    this.reviews.end(runId);
    this.running.delete(runId);
  }

  discardRun(runId: string): void {
    this.continued.delete(runId);
    this.navigations.discardRun(runId);
    this.leave(runId);
  }

  discardRuns(runIds: Iterable<string>): void {
    for (const id of runIds) this.discardRun(id);
  }

  clearTask(taskId: string): void {
    for (const [id, entry] of this.continued)
      if (entry.taskId === taskId) this.continued.delete(id);
    for (const [id, entry] of this.running) if (entry.taskId === taskId) this.running.delete(id);
    this.navigations.clearTask(taskId);
    this.reviews.clearTask(taskId);
  }

  clear(): void {
    this.continued.clear();
    this.running.clear();
    this.navigations.clear();
    this.reviews.clear();
  }
}

export class SpokenExecution {
  private sequence: Sequence | undefined;
  private readonly ctx: TurnContext;
  private brief: string | undefined;
  private generation = 0;
  private planned = false;
  private priorUsers = new Set<string>();
  private waiting: { id: string; priorQuestions: Set<string>; pending: PendingFields } | undefined;

  private questions() {
    return this.deps.blocks().filter((b) => b.kind === 'question' && b.runId === this.deps.run.id);
  }

  private cancelled() {
    return this.questions().some(
      (b) =>
        b.kind === 'question' &&
        (b.skipped || b.status === 'declined' || b.status === 'interrupted'),
    );
  }

  constructor(
    private readonly deps: SpokenExecutionDeps,
    private readonly reviews: CallReviewStore,
    private readonly enqueueNext: (runId: string, sequence: Sequence) => void,
    sequence?: Sequence,
  ) {
    this.sequence = sequence;
    this.ctx = {
      dataDir: deps.paths.root,
      agentDir: deps.paths.agentDir,
      inspected: new Map(),
      root: sequence?.root ?? deps.run,
      rootReferences: deps.rootReferences,
      ledger: deps.ledger,
      current: () => {
        const last = deps
          .blocks()
          .findLast(
            (b) =>
              b.runId === deps.run.id &&
              b.kind === 'user' &&
              !b.prompt &&
              !this.priorUsers.has(b.id),
          );
        if (last?.kind === 'user') return last.text;
        if (this.priorUsers.size) throw new Error('Wait for the updated request.');
        return deps.run.snapshot.input.text;
      },
      answer: (id) => {
        const final = finalRunAnswer(deps.blocks(), id);
        return final?.complete ? final.text : '';
      },
      outputs: () =>
        deps
          .blocks()
          .flatMap((b) =>
            b.kind === 'tool' &&
            b.runId === deps.run.id &&
            b.status === 'completed' &&
            b.output &&
            b.name !== 'command' &&
            b.name !== VOICE_CALL_TOOL
              ? [{ callId: b.callId, name: b.name, output: b.output }]
              : [],
          ),
      utterances: () => {
        // Branching leaves older runs in the ledger. Only expose prompts still in the transcript.
        const branch = new Set(
          deps.blocks().flatMap((b) => (b.kind === 'user' && b.prompt ? [b.runId] : [])),
        );
        return new Map(
          deps.ledger
            .task(deps.taskId)
            .runs.filter(
              (r) =>
                r.id !== deps.run.id &&
                branch.has(r.id) &&
                !r.snapshot.fromCommand &&
                !r.snapshot.trigger,
            )
            .map((r) => [r.id, r.snapshot.input.text]),
        );
      },
      sources: () => {
        const valid = new Set(this.ctx.results());
        return deps.ledger
          .task(deps.taskId)
          .runs.flatMap(({ id, voiceStep }) =>
            voiceStep && valid.has(id)
              ? [{ runId: id, name: voiceStep.name, sourceRunId: voiceStep.sourceRunId }]
              : [],
          );
      },
      results: () => {
        const completed = new Set(
          deps.ledger
            .task(deps.taskId)
            .runs.filter(
              (r) =>
                r.id !== deps.run.id &&
                r.status === 'completed' &&
                !(r.voiceIntermediate && !r.voiceStep),
            )
            .map((r) => r.id),
        );
        const grouped = Map.groupBy(
          deps.blocks().filter((b) => completed.has(b.runId)),
          (b) => b.runId,
        );
        return [...grouped].flatMap(([id, blocks]) =>
          finalRunAnswer(blocks, id)?.complete ? [id] : [],
        );
      },
    };
  }

  revise(delivered = false) {
    this.generation++;
    if (!delivered)
      this.priorUsers = new Set(
        this.deps
          .blocks()
          .filter((b) => b.kind === 'user' && b.runId === this.deps.run.id)
          .map((b) => b.id),
      );
    this.planned = false;
    const { run, taskId } = this.deps;
    this.reviews.begin(taskId, run.id, !run.voiceStep, !!run.voiceContinuation);
    this.waiting = undefined;
    this.sequence = undefined;
    // A describe in flight still holds the previous generation's map.
    this.ctx.inspected = new Map();
    this.brief = undefined;
  }

  discover(id?: string) {
    return discoverSpokenCommands(this.ctx, id);
  }

  summarize(text: string) {
    this.brief = this.sequence ? undefined : publicTakeaway(text);
    if (!this.brief) return 'Use the local status only.';
    return 'Recorded the proposed takeaway. Give the full Markdown answer now.';
  }

  async plan(steps: unknown, id: string, resumeId?: string, signal?: AbortSignal) {
    const version = this.generation;
    if (this.deps.run.snapshot.fromCommand) throw new Error('No nested command handoff.');
    if (this.planned || this.sequence || !this.reviews.get(this.deps.run.id)?.canHandOff) {
      this.sequence = undefined;
      throw new Error('The handoff was cancelled. Ask for a new request.');
    }
    const waiting = this.waiting;
    if (this.cancelled()) throw new Error('The question was cancelled. Do not run a command.');
    if (waiting?.id !== resumeId) throw new Error('Stale command plan. Check the latest question.');
    if (
      waiting &&
      !this.questions().some(
        (b) =>
          b.kind === 'question' &&
          !waiting.priorQuestions.has(b.id) &&
          b.status === 'completed' &&
          b.answer?.trim(),
      )
    )
      throw new Error('Ask for the missing fields before continuing.');
    const plans = await planSpokenCommands(this.ctx, steps, waiting?.pending);
    const last = 'fields' in plans ? undefined : plans.at(-1);
    const continuation = last?.step.continueWithAgent
      ? await freezeAgentReturn(this.ctx, this.reviews, last.scope)
      : undefined;
    signal?.throwIfAborted();
    if (version !== this.generation) throw new Error('The request changed. Review it again.');
    if (this.sequence || this.waiting !== waiting) {
      this.sequence = undefined;
      throw new Error('Overlapping plans. Review the request again.');
    }
    if ('fields' in plans) {
      // The tool result keeps the known values and missing keys with this plan version.
      // Only a subsequent answered question from this run may resume it.
      this.waiting = {
        id,
        pending: plans,
        priorQuestions: new Set(this.questions().map((b) => b.id)),
      };
      return JSON.stringify({ resumeId: id, fields: plans.fields, next: 'ask_user' });
    }
    this.waiting = undefined;
    this.planned = true;
    this.sequence = {
      root: this.ctx.root,
      steps: plans,
      index: 0,
      ...(continuation ? { continuation } : {}),
    };
    return 'Validated for handoff after this run. Do not repeat it or report success.';
  }

  async finish() {
    const { ledger, taskId, run } = this.deps;
    const sequence = this.sequence;
    const next = sequence?.steps[0];
    const agent = sequence?.continuation;
    const answer = this.ctx.answer(run.id);
    if (!sequence || (!next && !agent)) {
      const brief = this.brief;
      if (
        !run.voiceStep &&
        this.reviews.get(run.id)?.canHandOff &&
        brief &&
        confirmedTakeaway(brief, this.deps.blocks(), run.id)
      ) {
        await ledger.change((data) => {
          const current = data.tasks.find((t) => t.id === taskId)?.runs.at(-1);
          if (current?.id === run.id && current.status === 'running') current.voiceBrief = brief;
        });
      }
      return;
    }
    const blocks = this.deps.blocks();
    const final = finalRunAnswer(blocks, run.id);
    const receipt = ledger.run(taskId, run.id).voiceStep?.receipt;
    const handler = run.voiceStep?.plugin?.dispatch;
    if (
      this.cancelled() ||
      !this.reviews.get(run.id)?.canHandOff ||
      blocks.some(
        (b) =>
          b.runId === run.id &&
          b.kind === 'tool' &&
          (b.status !== 'completed' || b.permission?.outcome === 'declined'),
      ) ||
      (handler && handler !== 'prompt' ? !receipt : Boolean(run.voiceStep && !final?.complete)) ||
      (final && !final.complete)
    )
      return haltAfter(this.deps, 'incomplete');
    if ((!next || next.step.source === 'previous') && (!answer.trim() || !final?.complete))
      return haltAfter(this.deps, 'missingText');
    try {
      if (!next) {
        if (agent) await returnToAgent(this.deps, sequence, agent, answer);
        return;
      }
      const response = await handOff(this.deps, sequence, next, answer);
      if (!response.duplicate && (sequence.steps.length > 1 || agent))
        this.enqueueNext(response.runId, {
          ...sequence,
          steps: sequence.steps.slice(1),
          index: sequence.index + 1,
        });
    } catch (error) {
      if (!run.voiceStep) throw error;
      await haltAfter(this.deps, 'unavailable');
    }
  }
}
