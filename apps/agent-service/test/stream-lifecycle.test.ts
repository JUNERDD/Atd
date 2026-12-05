import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { parse, ShellCallFrameSchema } from '@atd/agent-contracts';
import { EventLog } from '../dist/event-log.js';
import { Ledger } from '../dist/ledger.js';
import { ProgressBoard } from '../dist/computer/progress.js';
import { startTestService } from './service-harness.ts';
import { openStream } from './stream-client.ts';

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('The stream did not finish disconnecting.');
    await delay(5);
  }
}

test('stopping a server releases its event, ledger and progress subscriptions', async (t) => {
  const observed = { events: 0, ledger: 0, progress: 0 };
  // These originals are deliberately invoked with the concrete instance through .call below.
  // oxlint-disable typescript/unbound-method
  const publish = EventLog.prototype.onPublish;
  const changed = Ledger.prototype.onChanged;
  const progress = ProgressBoard.prototype.onProgress;
  // oxlint-enable typescript/unbound-method
  t.mock.method(
    EventLog.prototype,
    'onPublish',
    function (this: EventLog, listener: Parameters<EventLog['onPublish']>[0]) {
      return publish.call(this, (event) => {
        observed.events += 1;
        listener(event);
      });
    },
  );
  t.mock.method(Ledger.prototype, 'onChanged', function (this: Ledger, listener: () => void) {
    return changed.call(this, () => {
      observed.ledger += 1;
      listener();
    });
  });
  t.mock.method(
    ProgressBoard.prototype,
    'onProgress',
    function (this: ProgressBoard, listener: Parameters<ProgressBoard['onProgress']>[0]) {
      return progress.call(this, (frame) => {
        observed.progress += 1;
        listener(frame);
      });
    },
  );
  const harness = await startTestService();
  t.after(() => harness.stop());
  const stream = await openStream(harness.baseUrl, harness.config.token);
  stream.send({ type: 'subscribe', epoch: harness.config.epoch, seq: 0, status: true });
  await stream.next('status');
  stream.close();
  await harness.service.stop();
  observed.events = observed.ledger = observed.progress = 0;
  // The service handle remains reachable to its embedding host. Its stopped HTTP server must
  // release observers even when that host retains the ledger and event log for diagnostics.
  harness.service.events.publish({
    taskId: 'closed-task',
    runId: null,
    executionId: 'closed-execution',
    type: 'capability.resolved',
    data: { requestId: 'closed-request', ok: false, error: 'probe' },
  });
  await harness.service.ledger.change(() => {});
  harness.service.computer.coordinator.progress.accept(
    {
      taskId: 'closed-task',
      runId: 'closed-run',
      actionId: 'closed-action',
      operationId: 'closed-operation',
      hostGeneration: 1,
      seq: 1,
      phase: 'cleared',
      validUntil: new Date(Date.now() + 1000).toISOString(),
      geometry: { kind: 'unavailable' },
    },
    1,
  );
  assert.deepEqual(observed, { events: 0, ledger: 0, progress: 0 });
});

type Harness = Awaited<ReturnType<typeof startTestService>>;

/** `files.import`'s time limit, which no other timer of the service uses. */
const IMPORT_LIMIT_MS = 600_000;

const DECLARE = {
  type: 'capability.declare',
  modules: [
    { module: 'clipboard', ops: ['clipboard.read'] },
    { module: 'files', ops: ['files.import'] },
  ],
};

/** A task's call as the desktop tool builds it; its gate allows once. */
function task(runId: string) {
  return {
    kind: 'task' as const,
    taskId: 'test-task',
    runId,
    toolCallId: `call-${runId}`,
    gate: async () => 'once' as const,
    unattended: () => false,
    audit: () => undefined,
  };
}

/** A stream connection that declared the shell modules, as the shell's control stream does. */
async function shellStream(harness: Harness) {
  const stream = await openStream(harness.baseUrl, harness.config.token);
  stream.send(DECLARE);
  const declared = await stream.next('capability.declared');
  return { stream, connectionId: String(declared.connectionId), ops: declared.ops };
}

test('shell calls round trip on the declaring connection, and reconnects release their resources', async (t) => {
  const harness = await startTestService();
  t.after(() => harness.stop());
  const { broker, modules } = harness.service.capabilityLayer;
  const shell = harness.service.shellHost;
  const scheduled = t.mock.method(globalThis, 'setTimeout');
  const cleared = t.mock.method(globalThis, 'clearTimeout');
  const controllers: AbortController[] = [];
  t.after(() => controllers.forEach((controller) => controller.abort()));
  const connections = new Set<string>();
  for (let cycle = 0; cycle < 8; cycle += 1) {
    const { stream, connectionId, ops } = await shellStream(harness);
    assert.deepEqual(ops, ['clipboard.read', 'files.import']);
    connections.add(connectionId);
    const controller = new AbortController();
    controllers.push(controller);
    const runId = `run-${cycle}`;
    const result = broker.invoke(task(runId), 'files.import', {}, { signal: controller.signal });
    const { call } = parse(ShellCallFrameSchema, await stream.next('capability.call'));
    assert.deepEqual(call.consumer, { kind: 'task', taskId: 'test-task', runId });
    assert.deepEqual(
      shell.forTask('test-task').map(({ capability }) => capability),
      ['files.import'],
    );
    const value = { files: [], failures: [] };
    stream.send({ type: 'capability.reply', id: call.id, ok: true, value });
    assert.deepEqual(await result, value);
    assert.deepEqual(shell.pending(), []);
    stream.close();
    await until(() => modules.serving('files') === undefined);
    await assert.rejects(broker.invoke(task('disconnected-run'), 'files.import', {}), {
      code: 'capability_unavailable',
    });
  }
  assert.equal(connections.size, 8, 'every reconnect declared afresh');
  const limits = scheduled.mock.calls.filter((call) => call.arguments[1] === IMPORT_LIMIT_MS);
  assert.equal(limits.length, 8);
  const released = new Set(cleared.mock.calls.map((call) => call.arguments[0]));
  const retained = {
    abortListeners: controllers.reduce(
      (count, controller) => count + getEventListeners(controller.signal, 'abort').length,
      0,
    ),
    limitTimers: limits.filter((call) => !released.has(call.result)).length,
  };
  assert.deepEqual(retained, { abortListeners: 0, limitTimers: 0 });
});

test('a cancelled call tells the shell and releases its listener and time limit', async (t) => {
  const harness = await startTestService();
  t.after(() => harness.stop());
  const scheduled = t.mock.method(globalThis, 'setTimeout');
  const cleared = t.mock.method(globalThis, 'clearTimeout');
  const { stream } = await shellStream(harness);
  t.after(() => stream.close());
  const controller = new AbortController();
  const result = harness.service.capabilityLayer.broker.invoke(
    task('cancel-run'),
    'files.import',
    {},
    { signal: controller.signal },
  );
  const { call } = parse(ShellCallFrameSchema, await stream.next('capability.call'));
  controller.abort();
  await assert.rejects(result, { code: 'cancelled' });
  assert.equal((await stream.next('capability.cancel')).id, call.id);
  assert.deepEqual(harness.service.shellHost.pending(), []);
  const limit = scheduled.mock.calls.find((entry) => entry.arguments[1] === IMPORT_LIMIT_MS);
  assert.ok(limit);
  assert.deepEqual(
    {
      abortListeners: getEventListeners(controller.signal, 'abort').length,
      limitCleared: cleared.mock.calls.some((entry) => entry.arguments[0] === limit.result),
    },
    { abortListeners: 0, limitCleared: true },
  );
});

test('only the declaring connection answers its calls, and its close ends them', async (t) => {
  const harness = await startTestService();
  t.after(() => harness.stop());
  const { broker } = harness.service.capabilityLayer;
  const { stream } = await shellStream(harness);
  const other = await openStream(harness.baseUrl, harness.config.token);
  t.after(() => other.close());
  const busy = broker.invoke({ kind: 'renderer' }, 'clipboard.read', {});
  const first = parse(ShellCallFrameSchema, await stream.next('capability.call')).call;
  const error = { code: 'busy', message: 'Another dialog is open.' };
  stream.send({ type: 'capability.reply', id: first.id, ok: false, error });
  await assert.rejects(busy, error);
  const result = broker.invoke({ kind: 'renderer' }, 'clipboard.read', {});
  const { call } = parse(ShellCallFrameSchema, await stream.next('capability.call'));
  other.send({ type: 'capability.reply', id: call.id, ok: true, value: { text: 'forged' } });
  other.send({ type: 'ping' });
  await other.next('pong');
  stream.close();
  await assert.rejects(result, { code: 'capability_unavailable', remedy: 'open-atd' });
});

test("a call's time limit ends it and tells the shell", async (t) => {
  const harness = await startTestService();
  t.after(() => {
    t.mock.timers.reset();
    return harness.stop();
  });
  const { stream } = await shellStream(harness);
  t.after(() => stream.close());
  const controller = new AbortController();
  t.after(() => controller.abort());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const result = harness.service.capabilityLayer.broker.invoke(
    { kind: 'renderer' },
    'files.import',
    {},
    { signal: controller.signal },
  );
  const { call } = parse(ShellCallFrameSchema, await stream.next('capability.call'));
  t.mock.timers.tick(IMPORT_LIMIT_MS);
  await assert.rejects(result, { code: 'timeout' });
  t.mock.timers.reset();
  assert.equal((await stream.next('capability.cancel')).id, call.id);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('service stop ends shell calls and keeps none for a restart', async (t) => {
  const harness = await startTestService();
  t.after(() => harness.stop());
  const scheduled = t.mock.method(globalThis, 'setTimeout');
  const cleared = t.mock.method(globalThis, 'clearTimeout');
  const controller = new AbortController();
  t.after(() => controller.abort());
  const { stream } = await shellStream(harness);
  t.after(() => stream.close());
  const shell = harness.service.shellHost;
  const result = harness.service.capabilityLayer.broker.invoke(
    task('stopped-run'),
    'files.import',
    {},
    { signal: controller.signal },
  );
  await stream.next('capability.call');
  assert.equal(shell.forTask('test-task').length, 1);
  const rejected = assert.rejects(result, { code: 'capability_unavailable' });
  await harness.service.stop();
  await rejected;
  const limit = scheduled.mock.calls.find((entry) => entry.arguments[1] === IMPORT_LIMIT_MS);
  assert.ok(limit);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assert.ok(cleared.mock.calls.some((entry) => entry.arguments[0] === limit.result));
  // Nothing of a shell call is persisted: a restart has none to drop.
  assert.deepEqual(shell.pending(), []);
  assert.deepEqual(harness.service.ledger.data.pendingCapabilities, []);
});
