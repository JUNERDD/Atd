import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import {
  ErrorEnvelopeSchema,
  isActiveStatus,
  parse,
  ShellDeclaredFrameSchema,
  StatusResponseSchema,
  SubmitTaskResponseSchema,
  TaskResponseSchema,
  type SubmitTaskResponse,
  type TaskRun,
} from '@atd/agent-contracts';
import { heldMessageInput } from '../dist/tasks/held-queue.js';
import { fakeModelServer } from './fake-model-server.ts';
import { startTestService } from './service-harness.ts';
import { openStream } from './stream-client.ts';

type Harness = Awaited<ReturnType<typeof startTestService>>;

async function submit(harness: Harness, text: string): Promise<SubmitTaskResponse> {
  const response = await harness.call('/v1/tasks', {
    method: 'POST',
    body: JSON.stringify({
      operationId: randomUUID(),
      input: heldMessageInput(text),
      tools: [],
      memory: false,
    }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return parse(SubmitTaskResponseSchema, await response.json());
}

async function status(harness: Harness) {
  const response = await harness.call('/v1/status');
  assert.equal(response.status, 200);
  return parse(StatusResponseSchema, await response.json());
}

async function waitForRun(
  harness: Harness,
  { taskId, runId }: SubmitTaskResponse,
): Promise<TaskRun> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const response = await harness.call(`/v1/tasks/${taskId}`);
    assert.equal(response.status, 200);
    const { task } = parse(TaskResponseSchema, await response.json());
    const run = task.runs.find((candidate) => candidate.id === runId);
    assert.ok(run);
    if (!isActiveStatus(run.status)) return run;
    assert.ok(Date.now() < deadline, `Run ${runId} stayed ${run.status} for 15 s.`);
    await setTimeout(25);
  }
}

test(
  'active recovered work refuses an update and the replacement service remains ready',
  { timeout: 40_000 },
  async (t) => {
    const recoveredPrompt = 'Complete the task recovered from the queued ledger.';
    const nextPrompt = 'Confirm ordinary task acceptance after update refusal.';
    const enteredModel = Promise.withResolvers<void>();
    const releaseModel = Promise.withResolvers<void>();
    const model = await fakeModelServer(async (prompt) => {
      if (prompt.includes(recoveredPrompt)) {
        enteredModel.resolve();
        await releaseModel.promise;
        return 'Recovered task completed.';
      }
      return 'New task completed.';
    });
    const fixtureEnv = {
      AI_AGENT_TEMP_API_KEY: 'update-recovery-fixture',
      AI_AGENT_TEMP_PROVIDER: 'openai-compatible',
      AI_AGENT_TEMP_BASE_URL: model.baseUrl,
      AI_AGENT_TEMP_MODEL: 'fake-model',
    };
    const previous = Object.entries({ ...fixtureEnv, AI_ATD_HOME: undefined }).map(
      ([name]) => [name, process.env[name]] as const,
    );
    Object.assign(process.env, fixtureEnv);
    let harness: Harness | undefined;
    let closeShell: (() => void) | undefined;
    t.after(async () => {
      releaseModel.resolve();
      closeShell?.();
      try {
        await harness?.stop();
      } finally {
        await model.close();
        for (const [name, value] of previous) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    });

    harness = await startTestService();
    const settings = await harness.call('/v1/settings', {
      method: 'PATCH',
      body: JSON.stringify({ summaryTitles: false }),
    });
    assert.equal(settings.status, 200);
    const { epoch: previousEpoch, serviceId } = harness.config;
    // Keep the accepted run queued until the old service stops. The replacement dispatches it.
    harness.service.manager.pauseForDataImport();
    const queued = await submit(harness, recoveredPrompt);
    assert.equal(harness.service.ledger.run(queued.taskId, queued.runId).status, 'queued');
    assert.equal(model.prompts.length, 0);

    await harness.restart();
    assert.equal(harness.config.serviceId, serviceId);
    assert.equal(harness.config.epoch, previousEpoch + 1);
    assert.ok(harness.service.report.requeued.includes(queued.runId));
    const shell = await openStream(harness.baseUrl, harness.config.token);
    closeShell = shell.close;
    shell.send({ type: 'capability.declare', modules: [] });
    parse(ShellDeclaredFrameSchema, await shell.next('capability.declared'));
    await enteredModel.promise;
    assert.equal(harness.service.ledger.run(queued.taskId, queued.runId).status, 'running');

    const refusal = await harness.call('/v1/admin/update-quiesce', {
      method: 'POST',
      epoch: String(harness.config.epoch),
      body: JSON.stringify({ operation: 'acquire', leaseId: randomUUID(), serviceId }),
    });
    assert.equal(refusal.status, 409, await refusal.clone().text());
    const { error } = parse(ErrorEnvelopeSchema, await refusal.json());
    assert.equal(error.code, 'conflict');
    assert.match(error.message, /finish active and queued work/i);
    const during = await status(harness);
    assert.equal(during.draining, false);
    assert.equal(during.activeRuns, 1);
    assert.equal(during.service.epoch, previousEpoch + 1);

    releaseModel.resolve();
    const recovered = await waitForRun(harness, queued);
    assert.equal(recovered.status, 'completed', recovered.error);
    const later = await submit(harness, nextPrompt);
    const completed = await waitForRun(harness, later);
    assert.equal(completed.status, 'completed', completed.error);
    assert.equal(model.prompts.filter((prompt) => prompt.includes(recoveredPrompt)).length, 1);
    assert.equal(model.prompts.filter((prompt) => prompt.includes(nextPrompt)).length, 1);
    const ready = await status(harness);
    assert.equal(ready.service.epoch, previousEpoch + 1);
    assert.equal(ready.draining, false);
    assert.equal(ready.activeRuns, 0);
  },
);
