// Run from the workspace root using Node's test runner. The real service uses only
// disposable data and a unique loopback endpoint. The shell reply is a synthetic fixture.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';

const root = path.resolve('apps/agent-service');
const source = (name) => pathToFileURL(path.join(root, name));
const { startTestService } = await import(source('test/service-harness.ts'));
const { openStream } = await import(source('test/stream-client.ts'));
const { createGate } = await import(source('dist/harness/gate.js'));

async function pendingPrompt(harness, toolCallId) {
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    const pending = harness.service.confirms.pending().find((p) => p.toolCallId === toolCallId);
    if (pending) return pending;
    await sleep(5);
  }
  throw new Error('The sensitive selection did not ask for consent.');
}

test(
  'selection.read through the existing authenticated service control route',
  { timeout: 30000 },
  async (t) => {
    const harness = await startTestService();
    let stream;
    t.after(async () => {
      stream?.close();
      await harness.stop();
    });
    stream = await openStream(harness.baseUrl, harness.config.token);

    stream.send({
      type: 'capability.declare',
      modules: [{ module: 'selection', ops: ['selection.read'] }],
    });
    const declaration = await stream.next('capability.declared');
    assert.deepEqual(declaration.ops, ['selection.read']);
    const broker = harness.service.capabilityLayer.broker;
    const taskId = 'synthetic-selection-task';
    const grants = new Set();
    let autoReviews = 0;

    function task(label) {
      const runId = 'synthetic-' + label;
      const toolCallId = 'selection-' + label;
      const gate = createGate({
        taskId,
        grants,
        runId: () => runId,
        executionId: () => runId,
        tier: 'auto',
        review: async () => {
          autoReviews++;
          return { decision: 'allow', reason: 'synthetic' };
        },
        unattended: () => false,
        sessions: { appendCustomEntry() {} },
        confirms: harness.service.confirms,
        audit() {},
        setStatus() {},
      });
      return { kind: 'task', taskId, runId, toolCallId, gate, unattended: () => false, audit() {} };
    }

    async function approve(consumer, decision, signal) {
      const count = stream.frames.filter((frame) => frame.type === 'capability.call').length;
      const result = broker.invoke(consumer, 'selection.read', {}, { signal }).then(
        (value) => ({ ok: true, value }),
        (error) => ({ ok: false, code: error.code, message: error.message }),
      );
      const pending = await pendingPrompt(harness, consumer.toolCallId);
      assert.equal(pending.askAlways, true);
      await stream.drain();
      assert.equal(stream.frames.filter((frame) => frame.type === 'capability.call').length, count);
      const reply = await harness.call('/v1/confirms', {
        method: 'POST',
        body: JSON.stringify({
          requestId: pending.id,
          revision: pending.revision,
          answer: { decision },
        }),
        signal: AbortSignal.timeout(3000),
      });
      assert.equal(reply.status, 200, await reply.text());
      return { result, count };
    }

    await t.test('an approved visible task is forwarded only after approval', async () => {
      const consumer = task('visible');
      const { result } = await approve(consumer, 'once');
      const { call } = await stream.next('capability.call');
      assert.deepEqual(call.consumer, { kind: 'task', taskId, runId: consumer.runId });
      assert.equal(call.op, 'selection.read');
      assert.deepEqual(call.input, {});
      stream.send({
        type: 'capability.reply',
        id: call.id,
        ok: true,
        value: { text: 'Synthetic selected text' },
      });
      assert.deepEqual(await result, { ok: true, value: { text: 'Synthetic selected text' } });
    });

    await t.test('the hidden-panel refusal from the shell is preserved', async () => {
      const { result } = await approve(task('hidden'), 'once');
      const { call } = await stream.next('capability.call');
      stream.send({
        type: 'capability.reply',
        id: call.id,
        ok: false,
        error: { code: 'capability_denied', message: 'The task panel is hidden' },
      });
      assert.deepEqual(await result, {
        ok: false,
        code: 'capability_denied',
        message: 'The task panel is hidden',
      });
    });

    await t.test('declining approval emits no native capability call', async () => {
      const { result, count } = await approve(task('declined'), 'declined');
      assert.equal((await result).ok, false);
      await stream.drain();
      assert.equal(stream.frames.filter((frame) => frame.type === 'capability.call').length, count);
    });

    await t.test('cancelling after approval retires that exact native call id', async () => {
      const controller = new AbortController();
      const { result } = await approve(task('cancelled'), 'once', controller.signal);
      const { call } = await stream.next('capability.call');
      controller.abort();
      assert.equal((await stream.next('capability.cancel')).id, call.id);
      assert.equal((await result).code, 'cancelled');
    });

    assert.equal(autoReviews, 0);
    assert.equal(grants.size, 0);
    assert.deepEqual(harness.service.shellHost.pending(), []);
  },
);
