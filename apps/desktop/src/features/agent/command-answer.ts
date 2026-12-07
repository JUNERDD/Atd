import {
  DEFAULT_COMMAND_TYPING,
  DEFAULT_COMMAND_TYPING_ANIMATION,
  writesBack,
  type CommandWriteAction,
} from '@atd/agent-contracts';
import type { TextWriteRequest, TextWriteResult, WriteTarget } from '../../client/agent/bridge';
import { showToast } from '../../components/toast-store';
import i18n from '../../i18n';
import { rendererPlatform } from '../../window-state';
import { readSettingsSnapshot } from '../settings/use-settings';
import { forgetCommandTarget, type SettledCommandRun } from './command-results';
import { agentApi } from './use-agent';

/** Why a write did not put the answer in (`text.write`). */
export type WriteRefusal = Extract<TextWriteResult, { ok: false }>['reason'];

const WRITE_MODES: Record<CommandWriteAction, TextWriteRequest['mode']> = {
  replaceSelection: 'selection',
  insertAfterSelection: 'afterSelection',
  insertAtCursor: 'cursor',
};

/**
 * The user's typing settings for a write: typing and its animation. A settings read that fails must
 * not hold the answer back, so the write then follows the defaults.
 */
export async function typingSettings(): Promise<Pick<TextWriteRequest, 'typing' | 'animation'>> {
  try {
    const settings = await readSettingsSnapshot();
    return { typing: settings.commandTyping, animation: settings.commandTypingAnimation };
  } catch (error) {
    console.error('The typing settings could not be read:', error);
    return { typing: DEFAULT_COMMAND_TYPING, animation: DEFAULT_COMMAND_TYPING_ANIMATION };
  }
}

/** Why the answer went on the clipboard instead of into `app`, in one sentence. */
export function refusalText(reason: WriteRefusal, app: string): string {
  return i18n.t(`tasks:commandOutput.refused.${reason}`, { app });
}

/** Why the answer was not written into `app`, as the note of the island's answer card. */
export function unwrittenText(reason: Exclude<WriteRefusal, 'interrupted'>, app: string): string {
  return i18n.t(`tasks:commandOutput.unwritten.${reason}`, { app });
}

export function windowsWriteWarning(reason: WriteRefusal, app: string): string | null {
  if (rendererPlatform() !== 'win32') return null;
  return i18n.t(`tasks:commandOutput.windowsWriteFailure.${reason}`, { app });
}

export async function copyWriteFallback(answer: string): Promise<void> {
  if (rendererPlatform() !== 'win32') await agentApi().copy(answer);
}

/** Treats a missing or rejected native reply as an unconfirmed write. */
export async function writeOutcome(
  write: () => Promise<TextWriteResult | undefined>,
): Promise<WriteRefusal | null> {
  try {
    const result = await write();
    if (result?.ok === true) return null;
    return result?.reason ?? 'failed';
  } catch (error) {
    console.error('The native shell did not write the answer:', error);
    return 'failed';
  }
}

/**
 * Writes `answer` into the field run `runId` recorded in another app, as `action` says, and
 * resolves with why it did not (null once written). The shell hides the panel and confirms the
 * write by showing it. The caller keeps the answer available when the write fails or stops.
 * A target the shell no longer knows is forgotten,
 * which retires the turn's apply button. The text is typed or pasted at once, with or without its
 * animation, as the user's typing settings say.
 */
export async function writeInto(
  runId: string,
  target: WriteTarget,
  action: CommandWriteAction,
  answer: string,
): Promise<WriteRefusal | null> {
  const typing = await typingSettings();
  const reason = await writeOutcome(() =>
    agentApi().writeText({
      target: target.id,
      mode: WRITE_MODES[action],
      text: answer,
      ...typing,
    }),
  );
  if (reason === 'targetGone') forgetCommandTarget(runId);
  return reason;
}

/** Writes into the recorded field and applies the platform's failed-write fallback. */
export async function writeAnswerBack(
  runId: string,
  target: WriteTarget,
  action: CommandWriteAction,
  answer: string,
): Promise<WriteRefusal | null> {
  const reason = await writeInto(runId, target, action, answer);
  if (reason) await copyWriteFallback(answer);
  return reason;
}

/** Writes into the recorded field and reports why the write did not finish. */
export async function writeAnswer(
  runId: string,
  target: WriteTarget,
  action: CommandWriteAction,
  answer: string,
): Promise<void> {
  const reason = await writeAnswerBack(runId, target, action, answer);
  if (!reason) return;
  const text = windowsWriteWarning(reason, target.app) ?? refusalText(reason, target.app);
  showToast({ kind: 'warning', text });
}

/** Acts on a completed run's answer as its command's output says (`followCommandRuns`). */
export async function actOnAnswer({ run, answer }: SettledCommandRun): Promise<void> {
  const { action, review } = run.output;
  if (action === 'copy') {
    await agentApi().copy(answer);
    showToast({ kind: 'info', text: i18n.t('tasks:commandOutput.copied') });
  } else if (
    writesBack(action) &&
    run.target?.writable &&
    !(
      run.target.selectionKind !== undefined &&
      run.target.selectionKind !== 'text' &&
      action === 'insertAfterSelection'
    ) &&
    !review
  )
    // A target that cannot take text leaves the answer in the conversation the panel shows.
    await writeAnswer(run.runId, run.target, action, answer);
}
