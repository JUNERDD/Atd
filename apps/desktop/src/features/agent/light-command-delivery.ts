import { writesBack } from '@atd/agent-contracts';
import type { RunStatus } from '../../client/agent/task-schema';
import { showToast } from '../../components/toast-store';
import i18n from '../../i18n';
import { refusalText, unwrittenText, writeInto } from './command-answer';
import { deliverShortcutBrief } from './command-results';
import { isCurrentIsland } from './island-owner';
import { hideHud, landsOnCard, letGo, showHud, type LightRun } from './light-command-run';
import { beginReview } from './light-review';
import { agentApi } from './use-agent';

/** Why a command's run gave no answer to use, as the island and the result card say it. */
export type ProgressReason = 'failed' | 'stopped' | 'startFailed' | 'empty';

export function progressText(key: ProgressReason, command: string): string {
  return i18n.t(`tasks:commandOutput.progress.${key}`, { command });
}

export function runProgressText(key: ProgressReason, run: LightRun): string {
  return progressText(key, run.launch.command.name);
}

export function notice(run: LightRun, message: string): void {
  if (isCurrentIsland(run)) void showHud(run, { phase: 'notice', message });
  // A run whose HUD a newer launch replaced reports where a background run would.
  else showToast({ kind: 'warning', text: message });
}

/**
 * Shows `answer`, which could not be written, on the run's answer card, with why (`note`; none
 * when the field could never take it). A run whose HUD a newer launch replaced puts it on the
 * clipboard instead, where a background run's would go.
 */
export function offer(run: LightRun, answer: string, note?: string): void {
  if (isCurrentIsland(run)) {
    const { name } = run.launch.command;
    const { voiceSessionId } = run.launch;
    const state = { phase: 'answer' as const, command: name, answer, ...(note ? { note } : {}) };
    if (
      voiceSessionId &&
      !writesBack(run.launch.output.action) &&
      !note &&
      !run.cancelled &&
      !run.handedOver
    ) {
      void showHud(run, state).then((shown) => {
        if (!shown) return;
        return deliverShortcutBrief(
          run.voice,
          { voiceSessionId, taskId: run.taskId, runId: run.runId },
          'delivered',
          () => isCurrentIsland(run) && !run.cancelled && !run.handedOver,
        );
      });
    } else {
      void showHud(run, state);
    }
    return;
  }
  agentApi()
    .copy(answer)
    .then(() => showToast({ kind: 'info', text: i18n.t('tasks:commandOutput.copied') }))
    .catch((error: unknown) => console.error('The unwritten answer was not copied:', error));
}

/**
 * The end of a light launch's own run. An answer under review (a write-back's) starts the review
 * while the run's HUD shows, keeping the task held for the versions to come; anything else lets
 * the task go. An answer that lands on the answer card (`landsOnCard`) shows there whole, where
 * the shell offers Copy, Insert and Open; a run that gave none after some of it streamed onto the
 * card leaves that on the card, saying why, rather than a notice.
 */
export async function endLightRun(
  run: LightRun,
  runId: string,
  status: RunStatus,
  answer: string,
): Promise<void> {
  const { target, output } = run.launch;
  const streamed = run.stream?.shown && isCurrentIsland(run) ? run.stream.text : '';
  run.stream?.end();
  const reviewed =
    status === 'completed' && answer !== '' && writesBack(output.action) && output.review;
  if (reviewed && isCurrentIsland(run)) return beginReview(run, runId, answer);
  letGo(run);
  // Never written by itself: one whose HUD a newer launch replaced goes on the clipboard.
  if (reviewed) return offer(run, answer);
  if (status !== 'completed' || !answer) {
    const stopped = status === 'stopped' || status === 'cancelled';
    const why = stopped ? 'stopped' : status === 'completed' && !streamed ? 'empty' : 'failed';
    return streamed
      ? offer(run, streamed, runProgressText(why, run))
      : notice(run, runProgressText(why, run));
  }
  // Only a write-back is written (`writesBack` narrows the action to one).
  if (!writesBack(output.action) || landsOnCard(run.launch)) return offer(run, answer);
  await hideHud(run);
  const reason = await writeInto(runId, target, output.action, answer);
  if (!reason) {
    const { voiceSessionId } = run.launch;
    if (voiceSessionId)
      await deliverShortcutBrief(
        run.voice,
        { voiceSessionId, taskId: run.taskId, runId },
        'written',
        () => isCurrentIsland(run) && !run.cancelled,
      );
    return;
  }
  if (reason !== 'interrupted') return offer(run, answer, unwrittenText(reason, target.app));
  // Only the beginning went in, while the person was working there: the whole answer goes on
  // the clipboard rather than a card over what they are doing.
  await agentApi().copy(answer);
  notice(run, refusalText(reason, target.app));
}
