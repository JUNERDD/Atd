import { memo, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { MAX_ANSWER_CHARS } from '@atd/agent-contracts';
import { Check, ChevronLeft, ChevronRight, Copy, ExternalLink, Minus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Button } from '@atd/ui/components/button';
import { Textarea } from '@atd/ui/components/textarea';
import { IconButton } from '../../components/icon-button';
import { ApprovalControls } from '../agent/transcript/approval-controls';
import { QuestionControls } from '../agent/transcript/question-block';
import { LazyMarkdown } from '../agent/transcript/lazy-markdown';
import { useCopyFeedback } from '../agent/transcript/use-copy-feedback';
import { QueueOptions } from './queue-options';
import { VoiceAttachments } from './voice-attachments';
import type { CallView } from './call-state';
import type { CallSession } from './call-session';

function Review({ call, review }: { call: CallSession; review: NonNullable<CallView['review']> }) {
  const { t } = useTranslation('voice');
  const { text, uncertain } = review;
  const { queue, request, selecting, sharing, attachments } = useSyncExternalStore(
    call.subscribe,
    call.snapshot,
  );
  const [loaded, setLoaded] = useState<string | null>(null);
  const frame = attachments.preview;
  const tooLong = request?.kind === 'input' && text.trim().length > MAX_ANSWER_CHARS;
  const { present } = attachments;
  const { copy, copied } = useCopyFeedback();
  const { t: task } = useTranslation('tasks');
  return (
    <div className="flex flex-col gap-2">
      {request?.kind === 'input' && !uncertain && <p>{request.title}</p>}
      <VoiceAttachments
        context={attachments.context}
        files={attachments.files}
        disabled={Boolean(uncertain || selecting)}
        {...(frame ? { preview: { frame, ready: setLoaded } } : {})}
        remove={(id) => call.removeAttachment(id)}
      />
      {!uncertain && !request && (sharing || review.reselect) && (
        <Button
          variant="outline"
          size="sm"
          disabled={selecting}
          onClick={() => call.control('share')}
        >
          {t(selecting && !frame ? 'call.selecting' : 'call.reselect')}
        </Button>
      )}
      <Textarea
        value={text}
        readOnly={uncertain || selecting}
        aria-label={t('call.review')}
        onChange={(e) => call.editReview(e.target.value)}
      />
      {tooLong && <p role="alert">{t('call.answerLimit')}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="secondary"
          disabled={selecting}
          onClick={() => void call.review(review, 'cancel')}
        >
          {t('cancel')}
        </Button>
        {uncertain ? (
          <Button variant="secondary" onClick={() => void copy(text)}>
            {task(copied ? 'conversation.copied' : 'conversation.copy')}
          </Button>
        ) : queue !== 'idle' && !request ? (
          <QueueOptions
            queue={queue}
            disabled={selecting || tooLong || !text.trim()}
            attached={present}
            send={(mode) => void call.review(review, 'send', mode)}
          />
        ) : (
          <>
            {present && (
              <Button
                variant="outline"
                disabled={selecting || tooLong || !text.trim()}
                onClick={() => void call.review(review, 'text')}
              >
                {t('ask.sendText')}
              </Button>
            )}
            <Button
              disabled={
                selecting ||
                tooLong ||
                !text.trim() ||
                Boolean(request && present) ||
                Boolean(frame && loaded !== frame.id)
              }
              onClick={() => void call.review(review, 'send')}
            >
              {t(frame ? 'call.confirmImage' : 'call.send')}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function CopyResult({ body }: { body: string }) {
  const { t } = useTranslation('tasks');
  const { copy, copied, pinned, unpin } = useCopyFeedback();
  return (
    <IconButton
      label={t(copied ? 'conversation.copied' : 'conversation.copyResponseLabel')}
      tooltipPinned={pinned}
      onPointerLeave={unpin}
      onClick={() => void copy(body)}
    >
      <>{copied ? <Check /> : <Copy />}</>
    </IconButton>
  );
}

type DetailProps = Pick<CallView, 'request' | 'results' | 'page' | 'review' | 'attachments'> & {
  call: CallSession;
  open: (runId: string) => void;
  hide: () => void;
};
export const CallDetail = memo(function CallDetail({
  call,
  open,
  request,
  results,
  page,
  review,
  attachments,
  hide,
}: DetailProps) {
  const { t } = useTranslation('voice');
  const result = results[page];
  const answer = !review && !request ? result : null;
  const title = request
    ? request.kind === 'input'
      ? request.voiceDraft
        ? t(`draft.${request.voiceDraft.kind}`)
        : t('call.question')
      : t('call.approve')
    : review
      ? t(attachments.preview ? 'call.reviewImage' : 'call.review')
      : answer?.title;
  const viewport = useRef<HTMLDivElement>(null);
  const key = request
    ? JSON.stringify([request.id, request.revision])
    : (review?.turnId ?? answer?.runId);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !key) return;
    element.scrollTop = call.getPosition(key);
  }, [call, key]);
  return (
    <section className="voice-detail bg-card text-card-foreground" aria-label={title}>
      <div className="flex items-center gap-1 p-2 pl-4">
        <h2 title={title} className="min-w-0 flex-1 truncate text-sm font-medium">
          {title}
        </h2>
        {answer && results.length > 1 && (
          <>
            <IconButton
              label={t('call.previous')}
              disabled={page === 0}
              onClick={() => call.page(page - 1)}
            >
              <ChevronLeft />
            </IconButton>
            <output
              aria-label={t('call.pages', { current: page + 1, total: results.length })}
              className="text-xs text-muted-foreground tabular-nums"
            >
              {page + 1}/{results.length}
            </output>
            <IconButton
              label={t('call.next')}
              disabled={page === results.length - 1}
              onClick={() => call.page(page + 1)}
            >
              <ChevronRight />
            </IconButton>
          </>
        )}
        {(answer || request || (review && call.snapshot().taskId)) && (
          <IconButton label={t('call.open')} onClick={() => open((answer ?? request)?.runId ?? '')}>
            <ExternalLink />
          </IconButton>
        )}
        {answer && (
          <>
            <CopyResult key={answer.runId} body={answer.body} />
            <IconButton label={t('call.hide')} onClick={hide}>
              <Minus />
            </IconButton>
          </>
        )}
      </div>
      <ScrollArea
        key={key}
        viewportRef={viewport}
        viewportProps={{
          // A shorter next page can clamp scrollTop before an effect cleanup runs.
          onScroll: (event) => {
            if (key) call.setPosition(key, event.currentTarget.scrollTop);
          },
        }}
        scrollShadow
        className="min-h-0"
      >
        <div className="px-4 pt-1 pb-4 text-sm wrap-anywhere select-text">
          {request?.kind === 'confirmation' ? (
            <ApprovalControls inCall request={request} focusOnMount={false} />
          ) : request?.voiceDraft ? (
            <QuestionControls request={request} focusOnMount={false} />
          ) : review ? (
            <Review review={review} call={call} />
          ) : request ? (
            <QuestionControls request={request} focusOnMount={false} />
          ) : answer ? (
            <LazyMarkdown text={answer.body} streaming={false} />
          ) : null}
        </div>
      </ScrollArea>
    </section>
  );
});
