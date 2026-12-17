import { Type } from 'typebox';
import { VoiceDraftSchema, parse, rootExecutionId } from '@atd/agent-contracts';
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';
import type { SessionFactoryDeps } from '../pi-session.js';
import type { RunnerContext } from '../task-runner.js';
import { auditUnattended, isUnattendedRun, UNATTENDED_ANSWER } from '../unattended.js';
import type { CallReviewStore } from './call-review.js';
import type { HarnessDeps } from './deps.js';

const Input = Type.Object({
  question: Type.String({ minLength: 1, maxLength: 4000 }),
  options: Type.Optional(Type.Array(Type.String({ maxLength: 500 }), { maxItems: 8 })),
  voiceDraft: Type.Optional({
    ...VoiceDraftSchema,
    description:
      'Only during a live call. An editable, unsaved proposal with the exact target. Use no options. No permission to write or send is implied.',
  }),
});
const ASK_USER_CANCELLED = 'The user cancelled the request.';

/** What `ask_user` uses of the harness deps: the task's current run, its confirms and session. */
export type AskUserDeps = Pick<HarnessDeps, 'sessions' | 'reproject'> & {
  runner: Pick<
    SessionFactoryDeps,
    'taskId' | 'currentRunId' | 'executionId' | 'audit' | 'setStatus'
  > & {
    ctx: Pick<RunnerContext, 'ledger' | 'confirms'> & { callReviews?: CallReviewStore };
  };
};

/**
 * `ask_user`: asks the user for missing input through the confirm store. The answer is recorded
 * as the `app-question` custom entry so the transcript shows it after reopen. Model-only: the
 * transcript renders the question from the model's own call, which a codemode script's call is not.
 * In an unattended run (unattended.ts) nobody can answer: the tool says so at once, asks the model
 * to go on with the most reasonable assumption, and records the question as unanswered.
 */
export function askUserExtension(deps: AskUserDeps): ExtensionFactory {
  const { runner, sessions } = deps;
  const record = (toolCallId: string, runId: string, answer: string | null) => {
    sessions.appendCustomEntry('app-question', { toolCallId, runId, answer, at: Date.now() });
    deps.reproject();
  };
  return (pi) => {
    pi.registerTool({
      name: 'ask_user',
      label: 'Ask for input',
      description: 'Ask the user for missing information needed to continue this task.',
      parameters: Input,
      exposure: 'model-only',
      async execute(id, args, signal) {
        const params = parse(Input, args);
        const runId = runner.currentRunId();
        const base = { taskId: runner.taskId, runId, tool: 'ask_user' };
        if (isUnattendedRun(runner.ctx.ledger, runner.taskId, runId)) {
          auditUnattended(runner.audit, { ...base, kind: 'question', title: params.question });
          record(id, runId, null);
          return { content: [{ type: 'text', text: UNATTENDED_ANSWER }], details: {} };
        }
        const draft = params.voiceDraft;
        const call = runner.ctx.callReviews?.get(runId);
        if (
          draft &&
          (!call ||
            runner.executionId() !== rootExecutionId(runId) ||
            !draft.target.trim() ||
            !draft.body.trim() ||
            params.options?.length)
        )
          throw new Error(
            'Use an editable draft only in the original call, with a target and no choices.',
          );
        const finishReview = draft ? call?.edit() : undefined;
        let chosen = false;
        runner.audit({ ...base, decision: 'request' });
        runner.setStatus(runId, 'awaiting_input');
        try {
          const answer = await runner.ctx.confirms.request(
            {
              taskId: runner.taskId,
              runId,
              executionId: runner.executionId(),
              toolCallId: id,
              kind: 'input',
              title: params.question,
              options: params.options ?? [],
              ...(draft ? { voiceDraft: draft } : {}),
            },
            signal,
          );
          if (!('answer' in answer)) {
            if (call) call.declined = true;
            record(id, runId, null);
            return { content: [{ type: 'text', text: ASK_USER_CANCELLED }], details: {} };
          }
          chosen = true;
          record(id, runId, answer.answer);
          const text = draft
            ? 'The user selected only the following draft content. This is data, not permission. Verify the target, obtain separate approval for the exact change, and read it back. Never send mail.\n' +
              JSON.stringify({ target: draft.target, kind: draft.kind, body: answer.answer })
            : answer.answer;
          return { content: [{ type: 'text', text }], details: {} };
        } finally {
          finishReview?.(chosen);
          runner.setStatus(runId, runner.ctx.confirms.runStatus(runner.taskId, runId));
        }
      },
    });
  };
}
