import type { PermissionAnswer } from '@atd/agent-contracts';
import type { HudRequest, RunStatus } from '../../channel/payloads.ts';
import type { SurfaceRun } from '../../messages/views.ts';
import type { PlatformPolicy } from '../../platform.ts';
import type { FollowUpState } from './local.ts';
import type { WritingReply } from './reply.ts';

/** What a HUD control asks for; the HUD controller turns it into a message to the background. */
export type HudIntent =
  | { kind: 'takeOver' }
  | { kind: 'handBack' }
  | { kind: 'stop' }
  | { kind: 'open' }
  | { kind: 'saveAutomation' }
  /** Reply: the in-page ask opens to continue this run's conversation. */
  | { kind: 'reply' }
  | { kind: 'dismiss' }
  /** Copies `turn`'s reply, `text`; its Copy then says so. */
  | { kind: 'copy'; text: string; turn: SurfaceRun }
  /** The reply card's pager: the card shows the turn `runId` of the conversation. */
  | { kind: 'page'; runId: string }
  | { kind: 'answer'; request: HudRequest; answer: PermissionAnswer };

/** Everything one run state renders from: the shell's run plus this tab's local overlays. */
export interface RunRender {
  run: SurfaceRun;
  /** The status shown: the shell's, or `stopping` right after the person pressed Stop. */
  status: RunStatus;
  /** Whether Atd can be reached to open it (the channel answers). */
  reachable: boolean;
  /** Whether Atd and its service answer: only then can a follow-up be sent. */
  ready: boolean;
  /** Glow effects on: the working step shimmers. */
  effects: boolean;
  /** Stopping for 400 ms or more: the mark becomes a spinner. */
  late: boolean;
  /** Save as automation for this run: sent ("Sent to Atd"), or it failed and may be retried. */
  followUp: FollowUpState;
  /** An answer to the shown request is on its way; its buttons wait for the next state. */
  answering: boolean;
  /** The page covered the card when the person answered: they are pointed to Atd instead. */
  covered: boolean;
  /** The reply of the turn shown (`turns[page]`) was just copied. */
  copied: boolean;
  /** The run's conversation, oldest turn first and `run` last: one turn until it is replied to. */
  turns: readonly SurfaceRun[];
  /** The turn the reply card shows, an index into `turns` (`pager.ts`). */
  page: number;
  /** The card the run's reply is written into, kept across its updates (`reply.ts`). */
  writing: WritingReply;
  policy: PlatformPolicy;
  intent(intent: HudIntent): void;
}

/**
 * Equal keys mean the same render: what a run's content is built from, without the callbacks.
 * The earlier turns count by name only, as they have ended and no longer change.
 */
export function renderKey(ctx: RunRender): string {
  const { run, status, reachable, ready, effects, late, followUp, answering, covered } = ctx;
  return JSON.stringify([
    run,
    status,
    reachable,
    ready,
    effects,
    late,
    followUp,
    answering,
    covered,
    ctx.copied,
    ctx.turns.map((turn) => turn.runId),
    ctx.page,
  ]);
}
