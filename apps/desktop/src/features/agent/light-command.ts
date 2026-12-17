import { finalAnswerText } from '@atd/agent-contracts';
import type {
  AgentEvent,
  CommandProgressAction,
  LightCommandBridge,
  TaskDetail,
} from '../../client/agent/bridge';
import type { VoiceBridge } from '../../client/voice-contract';
import { valuesSummary } from '../../client/agent/command-arguments';
import { isActive, type RunStatus } from '../../client/agent/task-schema';
import { showErrorToast } from '../../components/toast-store';
import { CardStream } from './card-stream';
import {
  bindShortcutTask,
  stopShortcutBrief,
  trackCommandRun,
  type SettledCommandRun,
} from './command-results';
import { actOnIsland, followIsland, isCurrentIsland, replaceIsland } from './island-owner';
import { runWaits } from './light-answer';
import { chooseLightRun } from './light-command-choose';
import {
  endLightRun,
  notice,
  offer,
  progressText,
  runProgressText,
  type ProgressReason,
} from './light-command-delivery';
import {
  hideHud,
  landsOnCard,
  letGo,
  lightBridge,
  lightRuns,
  showHud,
  stopRun,
  type LightHost,
  type LightLaunch,
  type LightRun,
} from './light-command-run';
import { actOnReview, closeReview, handReviewOver, settleReviewRun } from './light-review';

export { progressText, type LightHost, type ProgressReason };
const { holding } = lightRuns;

/**
 * Starts a light launch: its HUD shows at once, replacing any other, and the run starts on a
 * task held apart from the panel's view, so the panel keeps showing what it showed. The run it
 * replaces is cancelled while it is still going: finishing unseen, it would pull the focus back
 * to its field and write there while the person works elsewhere. A run that cannot start leaves a
 * notice whose Open shows the command's input step. An answer that lands on the answer card
 * (`landsOnCard`) streams onto it as it comes (`CardStream`).
 */
export async function startLightRun(
  launch: LightLaunch,
  light: LightCommandBridge,
  voice: VoiceBridge | undefined = window.desktop?.voice,
): Promise<void> {
  const run: LightRun = {
    launch,
    voice,
    taskId: null,
    runId: null,
    error: null,
    cancelled: false,
    handedOver: false,
    review: null,
    stream: null,
  };
  const { name } = launch.command;
  if (landsOnCard(launch))
    run.stream = new CardStream(
      (answer) => void showHud(run, { phase: 'answer', command: name, answer, streaming: true }),
      () => isCurrentIsland(run) && !run.cancelled && !run.handedOver,
    );
  replaceIsland({
    key: launch.target.id,
    holdKey: launch.target.id,
    identity: run,
    act: (action, host) => actOnRun(run, action, host),
    supersede: () => supersede(run),
    follow: (event, host) => followLightRun(run, event, host),
  });
  const summary = valuesSummary(launch.command, launch.input.arguments);
  void showHud(run, { phase: 'working', command: name, ...(summary ? { summary } : {}) });
  let detail: TaskDetail;
  try {
    detail = await light.submit(launch.target.id, {
      invocationId: crypto.randomUUID(),
      policy: null,
      taskId: null,
      commandId: launch.command.id,
      commandRevision: launch.command.revision,
      savedRun: null,
      input: launch.input,
      output: launch.output,
      ...(launch.shortcutId === undefined ? {} : { shortcutId: launch.shortcutId }),
    });
  } catch (error) {
    letGo(run);
    run.error = error;
    if (!run.cancelled) notice(run, runProgressText('startFailed', run));
    return;
  }
  trackCommandRun(launch, detail, true, (grown) => run.stream?.push(grown));
  const started = detail.task.runs.at(-1);
  run.taskId = detail.task.id;
  run.runId = started?.id ?? null;
  if (!started) return letGo(run);
  // A run already over never reaches `followCommandRuns`, which remembers only active runs.
  if (!isActive(started.status)) {
    if (run.cancelled) return letGo(run);
    const answer = started.status === 'completed' ? finalAnswerText(detail.blocks, started.id) : '';
    return end(run, started.id, started.status, answer);
  }
  holding.set(started.id, run);
  if (run.cancelled) stop(run);
  followIsland({ type: 'task', state: detail });
}

/** Whether a light run is still going: it has not ended (its hold is there) or failed to start. */
function going(run: LightRun): boolean {
  return run.runId ? holding.has(run.runId) : run.error === null;
}

/**
 * Cancels a light run a newer launch replaces, unless the panel took it over or it already ended
 * (its hold is gone, or it never started). One still submitting stops as soon as it starts. A
 * review ends as its card closing ends it, letting its task go.
 */
function supersede(run: LightRun) {
  if (run.handedOver) return;
  stopShortcutBrief(run.launch.voiceSessionId, run.voice);
  if (run.review) return closeReview(run);
  if (run.cancelled || !going(run)) return;
  cancel(run);
}

function stop(run: LightRun) {
  if (run.taskId && run.runId) stopRun(run.taskId, run.runId);
}

/** The run stops, quietly: its answer streams no more, and its end shows nothing. */
function cancel(run: LightRun) {
  stopShortcutBrief(run.launch.voiceSessionId, run.voice);
  run.cancelled = true;
  run.stream?.end();
  stop(run);
}

/**
 * Stop (or Escape) on the answer card while the run's answer streams onto it: the run stops, and
 * the card keeps what came of the answer, saying the run was stopped.
 */
function stopStreaming(run: LightRun) {
  const { stream } = run;
  if (!stream?.shown || run.cancelled || !going(run)) return;
  cancel(run);
  offer(run, stream.text, runProgressText('stopped', run));
}

/**
 * Takes a light run's end from `followCommandRuns` and says whether it handled it: that run's hold
 * goes, and while its HUD shows, the answer is written (the HUD goes as the write starts), shown
 * on the answer card where it cannot be written, offered for review, or a notice says why the run
 * gave none. A run of a review, whatever became of the review, is the review's to settle
 * (`settleReviewRun`), which lets its task go once. A run the person cancelled, or a newer launch
 * replaced, ends quietly. A run the panel took over is left to act as any other run.
 */
export function settleLightRun({ run: record, status, answer }: SettledCommandRun): boolean {
  const run = holding.get(record.runId);
  if (!run) return false;
  holding.delete(record.runId);
  if (run.review) {
    settleReviewRun(run, record.runId, status, answer);
    return !run.handedOver;
  }
  if (run.cancelled) {
    letGo(run);
    return true;
  }
  if (run.handedOver) {
    letGo(run);
    return false;
  }
  end(run, record.runId, status, answer);
  return true;
}

function end(run: LightRun, runId: string, status: RunStatus, answer: string) {
  endLightRun(run, runId, status, answer).catch((error: unknown) => {
    console.error('The light command run did not finish:', error);
  });
}

/** The panel takes the run over and shows it; the HUD goes. */
function handOver(run: LightRun, host: LightHost) {
  run.handedOver = true;
  run.stream?.end();
  void hideHud(run);
  handReviewOver(run);
  if (run.taskId) {
    bindShortcutTask(run.launch.voiceSessionId, run.taskId);
    host.openTask(run.taskId);
  } else {
    host.showInput(run.launch);
    if (run.error) showErrorToast(run.error);
  }
  host.reveal();
}

/**
 * A press on the HUD of a light run: Open (on a notice, the answer card or the review card) shows
 * it in the panel; cancel stops the working run (or the one streaming onto the answer card, whose
 * card went), stop the one streaming onto the card, which keeps what came; the review card's
 * actions are its review's (`actOnReview`). Changing the working run's values stops it and
 * offers its options again.
 */
export const actOnProgress = actOnIsland;

function actOnRun(run: LightRun, action: CommandProgressAction, host: LightHost): void {
  if (run.handedOver || run.review?.closed) return;
  if (action.action === 'change') {
    const light = lightBridge();
    const launch = changeLightRun(run);
    if (launch && light) chooseLightRun(launch, light);
    return;
  }
  if (action.action === 'open') return handOver(run, host);
  if (run.review) return actOnReview(run, action);
  if (action.action === 'stop') return stopStreaming(run);
  if (action.action === 'cancel') cancel(run);
}

/**
 * The person asked to change the values of the light run `target` shows while it works (its
 * values chip): the run stops, quietly, as a cancelled one does, and its launch is returned to be
 * offered again. Nothing was written yet, since the HUD goes as the write starts. Null when no
 * such run is still going there, or the run is under review (its card changes values itself).
 */
function changeLightRun(run: LightRun): LightLaunch | null {
  if (run.review || run.cancelled || !going(run)) return null;
  cancel(run);
  return run.launch;
}

/**
 * Follows the light run on screen: one that asks the person something (a confirmation or a
 * question), its own run or a version of its review, can only go on in the panel, which then
 * shows it.
 */
function followLightRun(run: LightRun, event: AgentEvent, host: LightHost): void {
  if (!run?.taskId || !run.runId || run.handedOver || run.cancelled) return;
  if (runWaits(event, run.taskId, run.runId) && holding.has(run.runId)) handOver(run, host);
}
