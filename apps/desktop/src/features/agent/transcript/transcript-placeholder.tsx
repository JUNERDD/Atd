import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Skeleton } from '@atd/ui/components/skeleton';
import { cn } from '@atd/ui/lib/utils';
import {
  LoadingPlaceholder,
  TextPlaceholder,
  type LineWidth,
} from '../../../components/loading-placeholder';
import './transcript-placeholder.css';

/** One line of an answer: a `TextPlaceholder` in the 24px line box of transcript prose. */
function AnswerLine({ width }: { width: LineWidth }) {
  return (
    <div className="py-0.5">
      <TextPlaceholder width={width} />
    </div>
  );
}

/**
 * One turn as `TurnView` lays a settled one out: the user's bubble at the trailing edge, the space
 * its hover actions keep, the turn header's check and label over its hairline, the answer's
 * lines, and the action row (shown on the last turn, kept as space on an earlier one).
 */
function TurnPlaceholder({
  bubble,
  answer,
  actions,
}: {
  bubble: 'short' | 'long';
  answer: readonly LineWidth[];
  actions: 'shown' | 'hidden' | 'none';
}) {
  return (
    <div className="transcript-placeholder-turn">
      <div className="transcript-placeholder-prompt" data-actions={actions !== 'none' || undefined}>
        <Skeleton className="transcript-placeholder-bubble" data-size={bubble} />
      </div>
      <div className="turn-header">
        <Skeleton className="size-3.5 shrink-0 rounded-full" />
        <span className="turn-header-label">
          <TextPlaceholder width="twoFifths" />
        </span>
      </div>
      <div>
        {answer.map((width, index) => (
          <AnswerLine key={index} width={width} />
        ))}
      </div>
      {actions !== 'none' && (
        <div className="transcript-placeholder-actions">
          {actions === 'shown' && (
            <>
              <Skeleton className="size-4 rounded-md" />
              <Skeleton className="size-4 rounded-md" />
              <Skeleton className="size-4 rounded-md" />
              <Skeleton className="size-4 rounded-md" />
              <Skeleton className="size-4 rounded-md" />
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Two placeholder turns (an earlier turn and the last one), shared across transcript fallbacks. */
function TranscriptTurns({ actions }: { actions: boolean }) {
  return (
    <>
      <TurnPlaceholder
        bubble="short"
        answer={['full', 'fourFifths']}
        actions={actions ? 'hidden' : 'none'}
      />
      <TurnPlaceholder
        bubble="long"
        answer={['full', 'full', 'twoThirds']}
        actions={actions ? 'shown' : 'none'}
      />
    </>
  );
}

/**
 * A conversation's turns while its transcript loads, for the inside of `.conversation-messages`:
 * an earlier turn and the last one, each a prompt bubble over a short answer. Like the turns it
 * stands in for, it rests at the bottom of a short column, above the composer. `actions` is false
 * in a subagent's view, whose turns carry no message or turn actions.
 */
export function TranscriptPlaceholder({
  label,
  actions = true,
}: {
  label: string;
  actions?: boolean;
}) {
  return (
    <LoadingPlaceholder label={label} className="gap-5">
      <TranscriptTurns actions={actions} />
    </LoadingPlaceholder>
  );
}

/**
 * A conversation that has not loaded yet, in the frame `Transcript` uses (`.conversation`, its
 * scroll area and messages column), so its turns replace the placeholder's in place.
 */
export function ConversationPlaceholder({
  label,
  className,
}: {
  label: string;
  className?: string;
}) {
  return (
    <div className={cn('conversation', className)}>
      <ScrollArea
        className="min-h-0 flex-1"
        viewportClassName="overlay-footer-fade transcript-viewport"
        gutter="none"
        scrollShadow
      >
        <div className="conversation-messages">
          <TranscriptPlaceholder label={label} />
        </div>
      </ScrollArea>
    </div>
  );
}

/**
 * A subagent drill-in conversation while its view chunk loads, matching `ChildTranscriptView`:
 * `.child-header` (`LayerHeader`'s 47px row with back button, breadcrumb, and bottom hairline)
 * over the scroll area with actionless turns (`actions={false}`).
 */
export function ChildConversationPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label} className="conversation child-conversation">
      <div className="child-header">
        <Skeleton className="-ml-1.5 size-7 shrink-0 rounded-2xl" />
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <TextPlaceholder width="full" className="w-20 min-w-0 shrink" />
          <TextPlaceholder width="full" className="w-28 min-w-0 shrink" />
        </div>
      </div>
      <ScrollArea
        className="min-h-0 flex-1"
        viewportClassName="overlay-footer-fade transcript-viewport"
        gutter="none"
        scrollShadow
      >
        <div className="conversation-messages">
          <div className="flex min-w-0 flex-col gap-5">
            <TranscriptTurns actions={false} />
          </div>
        </div>
      </ScrollArea>
    </LoadingPlaceholder>
  );
}
