import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_ANSWER_CHARS } from '@atd/agent-contracts';
import { Textarea } from '@atd/ui/components/textarea';
import type { AgentEvent } from '../../../client/agent/bridge';
import { answerRequest } from '../../../client/agent/bridge-client';
import type { InputRequest } from '../../../client/agent/permission-schema';
import { isActive } from '../../../client/agent/task-schema';
import { isTextEntryFocused } from '../../../lib/text-entry';
import { messageOf } from '../../../lib/errors';
import { agentApi } from '../use-agent';
import { VoiceDecisionButton } from './approval-controls';

type Edit = Pick<InputRequest, 'taskId' | 'runId' | 'id' | 'revision'> & {
  text: string;
  pending: boolean;
  error: string;
};

type Editors = {
  values: ReadonlyMap<string, Edit>;
  set: (key: string, value: Edit, expected?: Edit) => void;
};
const EditorsContext = createContext<Editors | null>(null);

function resolved(event: Extract<AgentEvent, { type: 'task' | 'snapshot' }>, edit: Edit) {
  if (event.type === 'task') {
    if (event.state.task.id !== edit.taskId) return false;
    const current = event.state.requests.find(
      (item) => item.runId === edit.runId && item.id === edit.id,
    );
    return !current || current.revision > edit.revision;
  }
  // A task no longer on screen gets summary updates only. A transient disconnect
  // must not discard edits to a request which may still be waiting.
  if (event.snapshot.error) return false;
  const task = event.snapshot.tasks.find((item) => item.id === edit.taskId);
  return !isActive(task?.runs.find((run) => run.id === edit.runId)?.status);
}

/** The full call and the original task share the unsent edits in this document.
 * Nothing enters the composer, storage, the microphone stream or a different request. */
export function DraftReviewScope({ children }: { children: ReactNode }) {
  const [values, update] = useState<ReadonlyMap<string, Edit>>(() => new Map());
  function set(key: string, value: Edit, expected?: Edit) {
    update((prior) => {
      // A late error cannot recreate a draft already resolved by another view.
      if (expected && prior.get(key) !== expected) return prior;
      return new Map(prior).set(key, value);
    });
  }

  const hasEdits = values.size > 0;
  useEffect(() => {
    if (!hasEdits || !window.desktop?.agent) return;
    return agentApi().onChange((event) => {
      if (event.type !== 'task' && event.type !== 'snapshot') return;
      update((prior) => {
        let next: Map<string, Edit> | undefined;
        for (const [key, edit] of prior) {
          if (!resolved(event, edit)) continue;
          next ??= new Map(prior);
          next.delete(key);
        }
        return next ?? prior;
      });
    });
  }, [hasEdits]);

  return <EditorsContext value={{ values, set }}>{children}</EditorsContext>;
}

export function DraftReview({
  request,
  focusOnMount,
}: {
  request: InputRequest;
  focusOnMount: boolean;
}) {
  const { t } = useTranslation('voice');
  const review = request.voiceDraft;
  const editors = useContext(EditorsContext);
  const [local, setLocal] = useState<{ key: string; edit: Edit } | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const { taskId, runId, id, revision } = request;
  const key = JSON.stringify([taskId, runId, id, revision]);
  useEffect(() => {
    if (focusOnMount && !isTextEntryFocused()) ref.current?.focus();
  }, [focusOnMount, key]);
  if (!review) return null;
  const fallback: Edit = {
    taskId,
    runId,
    id,
    revision,
    text: review.body,
    pending: false,
    error: '',
  };
  const edit = editors
    ? (editors.values.get(key) ?? fallback)
    : local?.key === key
      ? local.edit
      : fallback;
  const setEdit = (value: Edit, expected?: Edit) => {
    if (editors) {
      editors.set(key, value, expected);
      return;
    }
    setLocal((prior) => {
      if (expected && (prior?.key !== key || prior.edit !== expected)) return prior;
      return { key, edit: value };
    });
  };
  const disabled = edit.pending;
  const respond = async (skip: boolean) => {
    if (disabled || (!skip && !edit.text.trim())) return;
    const pending = { ...edit, pending: true, error: '' };
    setEdit(pending);
    try {
      await answerRequest(
        agentApi(),
        request,
        skip ? { skipped: true } : { answer: edit.text, reviewedDraft: true },
      );
      // Keep the reviewed text and disabled buttons until the task actually
      // drops this request. A successful reply can precede its stream event.
    } catch (cause) {
      setEdit({ ...edit, error: messageOf(cause) }, pending);
    }
  };
  return (
    <section className="question-form" aria-label={t(`draft.${review.kind}`)}>
      <p className="text-sm font-medium wrap-anywhere">{request.title}</p>
      <p className="text-xs wrap-anywhere whitespace-pre-wrap text-muted-foreground">
        {review.target}
      </p>
      <Textarea
        ref={ref}
        aria-label={t('draft.review')}
        value={edit.text}
        disabled={disabled}
        rows={5}
        maxLength={MAX_ANSWER_CHARS}
        onChange={(event) => setEdit({ ...edit, text: event.target.value, error: '' })}
      />
      <p className="text-xs text-muted-foreground">{t('draft.note')}</p>
      {edit.error && (
        <p className="text-xs text-destructive" role="alert">
          {edit.error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <VoiceDecisionButton
          size="sm"
          variant="secondary"
          disabled={disabled}
          onClick={() => void respond(true)}
        >
          {t('draft.skip')}
        </VoiceDecisionButton>
        <VoiceDecisionButton
          size="sm"
          disabled={disabled || !edit.text.trim()}
          onClick={() => void respond(false)}
        >
          {t('draft.continue')}
        </VoiceDecisionButton>
      </div>
    </section>
  );
}
