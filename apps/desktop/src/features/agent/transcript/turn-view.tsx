import { memo, useState, type ReactNode } from 'react';
import { finalAnswerText, finalRunAnswer } from '@atd/agent-contracts';
import { useTranslation } from 'react-i18next';
import type { Artifact, FileRef, TaskRun } from '../../../client/agent/task-schema';
import { NextStepsCard } from '../next-steps/next-steps-card';
import { NextStepsContext, type NextStepsOffer } from '../next-steps/use-next-steps-offer';
import { TaskFiles } from '../task-files';
import type { AdaptedTurn } from './adapter';
import { ActivityGroup } from './activity-group';
import { ArtifactCards } from './artifact-cards';
import { BlockView } from './block-view';
import { ComputerReviewNotices } from './computer-review-notices';
import { McpApprovalBanners } from './mcp-approval-banner';
import { McpAuthBanners } from './mcp-auth-banner';
import { commandReceipt } from './spoken-command';
import { isVoiceAgentMarker, resolveTurnRun } from './run-prompt';
import { useTurnArrival, type TurnArrivalHistory } from './turn-arrival';
import { TurnActions } from './turn-actions';
import { TurnHeader } from './turn-header';
import type { RequestIndex } from './turns';
import { UserMessage } from './user-message';

/** Every step of the turn's activity groups, in order. */
function activitySteps(items: AdaptedTurn['items']) {
  return items.flatMap((item) => (item.type === 'activity' ? item.view : []));
}

/** A continuation's actions use the full final message, just like its call card. */
function turnAnswer(turn: AdaptedTurn) {
  const blocks = turn.view.map((item) => item.source);
  if (turn.user && isVoiceAgentMarker(turn.user))
    return finalRunAnswer(blocks, turn.user.runId)?.text ?? '';
  return finalAnswerText(blocks);
}

/**
 * The activity group whose round of work is still going: the last group of a live turn, until
 * the answer or any other block follows it. Between steps — a tool finished, the next message
 * not yet streaming — no block in the group is live, so liveness alone would flash the settled
 * tally mid-round.
 */
function openActivityId(items: AdaptedTurn['items']): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (!item) continue;
    if (item.type === 'activity') return item.id;
    // An answer that has not produced text yet has not ended the work.
    if (item.block.kind !== 'assistant' || item.block.text.trim() !== '') return null;
  }
  return null;
}

/**
 * One turn. Memoized: the adapter keeps a settled turn's object across patches, so only the turn
 * a patch touched renders again while the answer streams.
 */
export const TurnView = memo(function TurnView({
  arrivalHistory,
  arrivalId,
  promptArrives,
  turn,
  runs,
  artifacts,
  anchors,
  requests,
  live,
  last,
  nextSteps = null,
  pending = false,
  copyable = true,
  modelName,
  status,
  onAttach,
}: {
  arrivalHistory: TurnArrivalHistory;
  arrivalId: string;
  promptArrives: boolean;
  turn: AdaptedTurn;
  runs: TaskRun[];
  artifacts: Artifact[];
  anchors: Set<string>;
  requests: RequestIndex;
  live: boolean;
  last: boolean;
  /** Last-turn suggestions stay outside the task-wide action context. */
  nextSteps?: NextStepsOffer | null;
  /** The run is accepted but its prompt has not reached the transcript yet. */
  pending?: boolean;
  /**
   * Offer the message and turn actions (copy, edit, regenerate, exports); a subagent's drill-in
   * view leaves them to its parent.
   */
  copyable?: boolean;
  /** Names the model instead of the turn's run; a subagent's view knows its child's own model. */
  modelName?: string;
  /** The run's terminal note (stopped, failed) on the last turn, above its action bar. */
  status?: ReactNode;
  onAttach: (file: FileRef) => void;
}) {
  const { t } = useTranslation('tasks');
  const settled = !(live && last);
  // A turn first shown while it ran settles in view, so its artifact cards arrive then.
  const [shownLive] = useState(!settled);
  const openId = settled ? null : openActivityId(turn.items);
  const liveFooter = live && last;
  const sectionClass = `transcript-turn${liveFooter ? ' transcript-turn-live' : ''}`;
  const { continuation, run, receiptRun } = resolveTurnRun(turn.user, runs);
  const receipt = commandReceipt(receiptRun);
  const pendingFiles = pending ? artifacts.filter((file) => file.runId === run?.id) : [];
  const section = useTurnArrival({
    history: arrivalHistory,
    id: arrivalId,
    promptArrives,
    live: liveFooter,
    items: turn.items,
  });
  return (
    <section ref={section} className={sectionClass} data-turn-id={turn.id}>
      {!continuation && turn.user && (
        <UserMessage user={turn.user} run={run} last={last} copyable={copyable} />
      )}
      {(liveFooter || settled) && (
        <TurnHeader
          startedAt={turn.startedAt}
          durationMs={turn.durationMs}
          modelName={modelName ?? turn.modelName}
          live={liveFooter}
          waiting={liveFooter ? turn.waiting : null}
          generation={turn.generation}
          usage={liveFooter ? null : turn.usage}
          nextStepsUsage={liveFooter ? undefined : run?.nextStepsUsage}
        />
      )}
      {turn.items.map((item) => {
        if (item.type === 'activity') {
          return (
            <ActivityGroup
              key={item.id}
              item={item}
              requests={requests}
              artifacts={artifacts}
              anchors={anchors}
              onAttach={onAttach}
              // A group still holding a running call or a pending request stays live even
              // after prose follows it.
              active={!settled && (item.id === openId || item.live)}
            />
          );
        }
        const files = anchors.has(item.block.id)
          ? artifacts.filter((file) => file.runId === item.block.runId)
          : [];
        const assistant = item.block.kind === 'assistant';
        return (
          <div
            key={item.block.id}
            className={assistant ? 'assistant-message' : undefined}
            aria-label={assistant ? t('conversation.assistantResponse') : undefined}
            data-turn-content={
              item.block.kind !== 'assistant' ||
              item.block.text.trim() ||
              item.block.error ||
              item.block.stopReason === 'aborted' ||
              files.length
                ? 'ready'
                : 'pending'
            }
          >
            <BlockView block={item.block} requests={requests} />
            {files.length > 0 && <TaskFiles files={files} onAttach={onAttach} />}
          </div>
        );
      })}
      {pendingFiles.length > 0 && <TaskFiles files={pendingFiles} onAttach={onAttach} />}
      {receipt && <output className="text-sm text-muted-foreground">{receipt}</output>}
      {status}
      {settled && !pending && <ComputerReviewNotices steps={turn.view} runs={runs} />}
      {/* What the turn saved, as cards that open each item, once it settled: the items exist once
          their calls complete, and the cards sit together instead of interrupting the stream. */}
      {settled && !pending && (
        <ArtifactCards steps={activitySteps(turn.items)} appear={shownLive} />
      )}
      {/* Collected from every activity group and held until the turn settles, so the banners sit
          together above the actions instead of interrupting the stream; the approval only
          applies from the next message anyway. */}
      {settled && !pending && <McpApprovalBanners steps={activitySteps(turn.items)} />}
      {settled && !pending && <McpAuthBanners steps={activitySteps(turn.items)} last={last} />}
      <NextStepsContext value={nextSteps}>
        {/* Held back only while this turn streams; earlier turns keep theirs during a run. */}
        {settled && !pending && copyable && (
          <TurnActions turn={turn} run={run} answer={turnAnswer(turn)} last={last} />
        )}
        {/* The suggestions saved for the last turn's completed run, under its actions. */}
        {settled && !pending && copyable && last && <NextStepsCard run={run} last={last} />}
      </NextStepsContext>
    </section>
  );
});
