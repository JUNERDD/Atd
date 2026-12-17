import { answerPreview, finalRunAnswer, isPluginDispatchRun } from '@atd/agent-contracts';
import type { TaskDetail } from '../../client/agent/bridge';
import { isActive, type TaskRun } from '../../client/agent/task-schema';
import i18n from '../../i18n';
import { pluginStatus, haltStatus } from '../agent/transcript/spoken-command';
import { callDelivery, commandBrief, makeResult, type Result } from './call-results';
import type { CallView } from './call-state';

/** A status and its transcript can arrive on different streams. Never pair an older
 * progress message with the final brief, even when that message has stopped streaming. */
function delivery(run: TaskRun, blocks: TaskDetail['blocks'], before?: Result) {
  const halt = haltStatus(run);
  const status = pluginStatus(run);
  const receipt = run.voiceStep?.receipt;
  if (status && (receipt === 'returned' || receipt === 'shown'))
    return { result: makeResult(run, status), brief: halt ?? status };

  const answer = finalRunAnswer(blocks, run.id);
  if (run.status !== 'completed') {
    // Preserve a readable partial if recovery briefly has only the failed status.
    if (before && !answer) return;
    return { result: makeResult(run, answer?.text ?? ''), brief: halt };
  }

  const waiting =
    answer?.streaming ||
    (run.answerPreview && (!answer || answerPreview(answer.text) !== run.answerPreview)) ||
    (!answer && (run.voiceBrief || receipt === 'text'));
  if (waiting) return;
  const unconfirmed = isPluginDispatchRun(run) && !receipt;
  const body = answer?.text ?? (unconfirmed ? status : undefined) ?? '';
  if (run.voiceIntermediate && !body && !halt) return;
  const result = makeResult(run, body, answer?.complete === false);
  if (halt) return { result, brief: halt };
  if (unconfirmed) return { result, brief: status };
  if (!answer?.complete) return { result };
  const actions = blocks.filter((block) => block.kind === 'tool' || block.kind === 'question');
  if (
    actions.some(
      (b) =>
        b.status === 'declined' ||
        (b.kind === 'question' ? b.skipped : b.permission?.outcome === 'declined'),
    )
  )
    return { result, brief: i18n.t('voice:call.declined') };
  if (actions.some((b) => b.status !== 'completed'))
    return { result, brief: i18n.t('voice:call.notFinished') };
  return {
    result,
    brief:
      commandBrief(run) ||
      callDelivery(run) ||
      status ||
      run.voiceBrief ||
      i18n.t('voice:call.done'),
  };
}

/** A command may accept its successor before its completion event arrives.
 * Reconcile pages in task order. A correction to a page never restarts playback. */
export class CallLedger {
  readonly turns = new Set<string>();
  private settled = new Set<string>();
  private revisions = new Map<string, number>();

  owns(run: TaskRun, sessionId: string) {
    return (
      run.voice?.kind === 'call' &&
      run.voice.sessionId === sessionId &&
      this.turns.has(run.voice.turnId)
    );
  }

  collect(detail: TaskDetail, sessionId: string, view: Pick<CallView, 'results' | 'page'>) {
    const { runs } = detail.task;
    const latest = runs.at(-1);
    if (!latest || !this.turns.size) return null;
    const previous = view.results;
    const entries = new Map(previous.map((item) => [item.runId, item]));
    let blocks: Map<string, TaskDetail['blocks']> | undefined;
    let brief: string | undefined;
    let changed = false;
    let silent = false;
    for (const run of runs) {
      if (
        !this.owns(run, sessionId) ||
        isActive(run.status) ||
        (run.voiceIntermediate && !run.voiceStep) ||
        (this.revisions.get(run.id) ?? -1) > detail.revision
      )
        continue;
      const before = entries.get(run.id);
      blocks ??= Map.groupBy(detail.blocks, (item) => item.runId);
      const page = delivery(run, blocks.get(run.id) ?? [], before);
      if (!page) continue;
      this.revisions.set(run.id, detail.revision);
      if (!before || before.body !== page.result.body || before.title !== page.result.title) {
        entries.set(run.id, page.result);
        changed = true;
      }
      // A completed final command may arrive before the agent's run. A failed
      // handoff instead settles on the command itself with a local halt notice.
      if (
        this.settled.has(run.id) ||
        run.voiceIntermediate ||
        (run.status === 'completed' && run.voiceStep?.continueWithAgent && !run.voiceStep.halt)
      )
        continue;
      this.settled.add(run.id);
      if (run !== latest) continue;
      brief = page.brief;
      silent = !brief;
    }
    if (!changed) return null;
    const results = runs.flatMap((run) => entries.get(run.id) ?? []);
    // A late block can insert a card before the one being read. Follow a new
    // tail only while this call still owns the task's latest run.
    const reading = previous[view.page]?.runId;
    const selected = results.findIndex((item) => item.runId === reading);
    const appended = results.at(-1)?.runId !== previous.at(-1)?.runId;
    const page =
      selected < 0 || (appended && this.owns(latest, sessionId)) ? results.length - 1 : selected;
    return { results, page, brief, silent };
  }
}

function pendingAdvanced(streamed: TaskDetail, receipt: TaskDetail, runId: string) {
  const current = streamed.requests.filter((request) => request.runId === runId);
  const submitted = receipt.requests.filter((request) => request.runId === runId);
  // Revisions are local to one request. A parallel approval and a question may
  // both start at revision 1. Approval and draft cards both hold the microphone.
  for (const request of current) {
    const previous = submitted.find((item) => item.id === request.id);
    if (previous && previous.revision !== request.revision)
      return request.revision > previous.revision;
  }
  const priority = (requests: TaskDetail['requests']) => {
    if (requests.some((item) => item.kind === 'confirmation')) return 2;
    if (requests.some((item) => item.kind === 'input' && item.voiceDraft)) return 1;
    return 0;
  };
  const difference = priority(current) - priority(submitted);
  if (difference) return difference > 0;
  return current.length > submitted.length;
}

/** Summary changes (including approvals) do not advance the transcript revision.
 * Select each independently so a late submit receipt cannot hide a pending decision. */
export function submittedCallDetail(receipt: TaskDetail, streamed: TaskDetail | null) {
  const submitted = receipt.task.runs.at(-1);
  const current = streamed?.task.runs.at(-1);
  if (!streamed || !current || !submitted || streamed.task.id !== receipt.task.id) return receipt;
  if (current.id !== submitted.id)
    return streamed.task.runs.some((r) => r.id === submitted.id) ? streamed : receipt;
  const active = isActive(submitted.status);
  let summary = receipt;
  if (isActive(current.status) !== active) summary = active ? streamed : receipt;
  else if (streamed.task.updatedAt !== receipt.task.updatedAt)
    summary = streamed.task.updatedAt > receipt.task.updatedAt ? streamed : receipt;
  else if (
    pendingAdvanced(streamed, receipt, current.id) ||
    (current.voiceOpen && !submitted.voiceOpen && !receipt.requests.length)
  )
    summary = streamed;
  const other = summary === streamed ? receipt : streamed;
  return other.revision > summary.revision
    ? { ...summary, blocks: other.blocks, revision: other.revision }
    : summary;
}
