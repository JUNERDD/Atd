import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { answerRequest } from '../client/agent/bridge-client';
import type { PermissionRequest } from '../client/agent/permission-schema';
import type { FileRef } from '../client/agent/task-schema';
import type { QueueState } from '../client/agent/transcript-schema';
import { normalizeDraft, type ComposerDraft } from '../features/composer-editor/draft';
import { draftFiles } from '../features/composer-editor/draft-attachments';
import { restoreQueue } from '../features/composer-editor/restore-queue';
import { agentApi } from '../features/agent/use-agent';
import { showErrorToast } from './toast-store';

/**
 * Sends text while a run is active. A pending input takes it as the answer; paused on an approval,
 * the message cuts in (the service declines what is waiting and delivers it now); otherwise it
 * queues behind the reply.
 */
async function deliverDuringRun(
  taskId: string,
  text: string,
  pendingInput: PermissionRequest | undefined,
  steer: boolean,
) {
  if (pendingInput) {
    await answerRequest(agentApi(), pendingInput, { answer: text });
  } else {
    await agentApi().queueMessage(taskId, text, steer ? 'steer' : 'followUp');
  }
}

export interface ComposerSubmissionOptions {
  draft: ComposerDraft;
  files: readonly FileRef[];
  onChange: (draft: ComposerDraft) => void;
  onSubmit: () => Promise<unknown>;
  onStop?: (() => Promise<QueueState>) | undefined;
  taskId: string | null;
  active: boolean;
  locked: boolean;
  pending: boolean;
  stopDisabled: boolean;
  pendingInput: PermissionRequest | undefined;
  pendingRequest: boolean;
  limit: number;
}

/**
 * Owns composer submission, mid-run delivery (answering pending input or queuing/steering text),
 * and stopping active runs with withdrawn-queue restoration.
 */
export function useComposerSubmission({
  draft,
  files,
  onChange,
  onSubmit,
  onStop,
  taskId,
  active,
  locked,
  pending,
  stopDisabled,
  pendingInput,
  pendingRequest,
  limit,
}: ComposerSubmissionOptions) {
  const { t } = useTranslation('panel');
  const [sending, setSending] = useState(false);

  const isSendDisabled = (visible: ComposerDraft) =>
    pending ||
    sending ||
    locked ||
    visible.text.length > limit ||
    (!visible.text.trim() && (active || !draftFiles(visible).length));

  // The handlers below catch every error and reset their flags after the try statement: React
  // Compiler 1.0 leaves a component uncompiled for `finally`, `throw`, or conditional expressions
  // inside `try`.
  async function send(visible: ComposerDraft, intercept?: () => boolean) {
    if (isSendDisabled(visible) || intercept?.()) return;
    if (!active) {
      try {
        await onSubmit();
      } catch (error) {
        showErrorToast(error);
      }
      return;
    }
    // Queued messages and answers are plain text, so chips wait for the run to finish.
    if (files.length) return showErrorToast(t('composer.attachAfterRun'));
    if (draft.chips.length) return showErrorToast(t('composer.chipsAfterRun'));
    const text = draft.text.trim();
    if (!taskId || !text) return;
    setSending(true);
    try {
      await deliverDuringRun(taskId, text, pendingInput, pendingRequest);
      onChange(normalizeDraft({ ...draft, text: '' }));
    } catch (error) {
      showErrorToast(error);
    }
    setSending(false);
  }

  async function stop() {
    if (stopDisabled || !onStop) return;
    try {
      // Restore what the service withdrew, not the last queue shown: Pi may have delivered an
      // item in the meantime, and a pending steer ("send now") is withdrawn too.
      const unsent = await onStop();
      const restored = restoreQueue(draft, unsent);
      if (restored !== draft) onChange(restored);
    } catch (error) {
      showErrorToast(error);
    }
  }

  async function act(visible: ComposerDraft, intercept?: () => boolean) {
    if (active) await stop();
    else await send(visible, intercept);
  }

  return { sending, isSendDisabled, send, stop, act };
}
