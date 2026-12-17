import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_ANSWER_CHARS } from '@atd/agent-contracts';
import { MessageCircleQuestion } from 'lucide-react';
import { Button } from '@atd/ui/components/button';
import { Input } from '@atd/ui/components/input';
import { Shimmer } from '@atd/ui/components/ai-elements/shimmer';
import { answerRequest } from '../../../client/agent/bridge-client';
import type { BlockOf } from '../../../client/agent/transcript-schema';
import type { InputRequest } from '../../../client/agent/permission-schema';
import { agentApi } from '../use-agent';
import { messageOf } from '../../../lib/errors';
import { isTextEntryFocused } from '../../../lib/text-entry';
import { ActivityRow } from './activity-row';
import { DraftReview } from './draft-review';
import { DetailBox } from './detail-box';
import { statusLabelKey } from './tool-copy';

/**
 * Question row in the normal tool-call chrome: leading icon, truncated title, trailing meta,
 * and an expandable body with the offered options plus the stored answer. Answering lives in
 * the composer popover (`QuestionControls`); the transcript never renders choice buttons.
 */
export function QuestionBlock({
  block,
  request,
}: {
  block: BlockOf<'question'>;
  request?: InputRequest | undefined;
}) {
  const { t } = useTranslation('tasks');
  const [open, setOpen] = useState(false);
  const running = block.status === 'running';
  const meta = request
    ? t('permission.waitingAnswer')
    : block.skipped
      ? t('question.skipped')
      : (block.answer ?? t(statusLabelKey(block.status)));
  const answer = !request && !block.skipped ? block.answer : null;
  const heading = (
    <>
      <ActivityRow.Title className="flex-initial" title={block.title}>
        {running ? <Shimmer as="span">{block.title}</Shimmer> : block.title}
      </ActivityRow.Title>
      {meta ? (
        <ActivityRow.Meta className="activity-meta" title={meta}>
          {meta}
        </ActivityRow.Meta>
      ) : null}
    </>
  );
  // No options and no stored answer: nothing to expand into, so render the static frame
  // without a trigger instead of an expandable row with an empty body.
  if (block.options.length === 0 && answer === null) {
    return (
      <div className="question-block">
        <ActivityRow.Root status={block.status}>
          <div className="activity-row-static">
            <ActivityRow.Icon chevron={false}>
              <MessageCircleQuestion className="row-icon" strokeWidth={1.75} />
            </ActivityRow.Icon>
            {heading}
          </div>
        </ActivityRow.Root>
      </div>
    );
  }
  return (
    <div className="question-block">
      <ActivityRow.Root open={open} onOpenChange={setOpen} status={block.status}>
        <ActivityRow.Trigger>
          <ActivityRow.Icon>
            <MessageCircleQuestion className="row-icon" strokeWidth={1.75} />
          </ActivityRow.Icon>
          {heading}
        </ActivityRow.Trigger>
        <ActivityRow.Content>
          <ActivityRow.Body className="question-body">
            <DetailBox variant="output" copyText={answer ?? undefined}>
              {block.options.length > 0 && (
                <ul className="question-option-list">
                  {block.options.map((option, index) => (
                    <li key={`${index}:${option}`}>{option}</li>
                  ))}
                </ul>
              )}
              {answer ? <p className="question-answer">{answer}</p> : null}
            </DetailBox>
          </ActivityRow.Body>
        </ActivityRow.Content>
      </ActivityRow.Root>
    </div>
  );
}

/**
 * Popover answer form for one pending question: title, option chips, a full-width free-text
 * field (Enter to send), and right-aligned Skip/Send actions. Autofocuses the first chip only
 * when the user is not typing (the composer or another text field); Esc bubbles to the popover
 * content to dismiss, never to skip.
 */
export function QuestionControls({
  request,
  focusOnMount = true,
}: {
  request: InputRequest;
  /** Focus the first chip (or the answer field) on mount; off after the popover pages. */
  focusOnMount?: boolean;
}) {
  const { t } = useTranslation('tasks');
  const { t: tp } = useTranslation('panel');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const firstOptionRef = useRef<HTMLButtonElement>(null);
  const answerRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!focusOnMount || isTextEntryFocused()) return;
    (firstOptionRef.current ?? answerRef.current)?.focus();
  }, [request.id, focusOnMount]);

  if (request.voiceDraft) return <DraftReview request={request} focusOnMount={focusOnMount} />;

  async function respond(answer: { answer: string } | { skipped: true }) {
    if (pending) return;
    if ('answer' in answer && !answer.answer.trim()) return;
    setPending(true);
    setError('');
    try {
      await answerRequest(agentApi(), request, answer);
      setDraft('');
    } catch (cause) {
      setError(messageOf(cause));
    }
    setPending(false);
  }

  return (
    <div className="question-form">
      <p className="text-sm font-medium">{request.title}</p>
      {request.options.length > 0 && (
        <div className="question-options">
          {request.options.map((option, index) => (
            <Button
              key={`${index}:${option}`}
              ref={index === 0 ? firstOptionRef : undefined}
              variant="outline"
              size="sm"
              className="question-option"
              disabled={pending}
              onClick={() => void respond({ answer: option })}
            >
              {option}
            </Button>
          ))}
        </div>
      )}
      <form
        className="question-answer-form"
        onSubmit={(event) => {
          event.preventDefault();
          // The popover portals this form out of the composer's DOM, but React still bubbles the
          // submit to the composer form, which would send its own draft as a second answer.
          event.stopPropagation();
          void respond({ answer: draft.trim() });
        }}
      >
        <Input
          ref={answerRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={tp('composer.answerPlaceholder')}
          aria-label={tp('composer.answerPlaceholder')}
          maxLength={MAX_ANSWER_CHARS}
          disabled={pending}
        />
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="question-actions">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() => void respond({ skipped: true })}
          >
            {t('question.skip')}
          </Button>
          <Button type="submit" size="sm" disabled={pending || !draft.trim()}>
            {t('question.send')}
          </Button>
        </div>
      </form>
    </div>
  );
}
