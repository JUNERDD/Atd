import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  ErrorEnvelopeSchema,
  parse,
  RouteManifestResponseSchema,
  SubmitTaskResponseSchema,
} from '@atd/agent-contracts';
import { ConnectionStore } from '../dist/credentials/connections.js';
import { AttachmentLoads } from '../dist/run-attachments.js';
import { heldMessageInput, startHeldRun, HeldQueue } from '../dist/tasks/held-queue.js';
import { RunAcceptance } from '../dist/tasks/accept-run.js';
import {
  UPDATE_LEASE_MS,
  UpdateQuiescence,
  type UpdateOperation,
} from '../dist/update-quiescence.js';
import { automationKit, quiet } from './automation-kit.ts';
import { startTestService } from './service-harness.ts';

const route = '/v1/admin/update-quiesce';
type Harness = Awaited<ReturnType<typeof startTestService>>;

function declare({ service }: Harness) {
  const id = randomUUID();
  service.shellHost.declare({ id, send: () => true }, { type: 'capability.declare', modules: [] });
  return () => service.shellHost.disconnected(id);
}

function payload(harness: Harness, operation: UpdateOperation, leaseId: string) {
  return { operation, leaseId, serviceId: harness.config.serviceId };
}

function post(
  harness: Harness,
  operation: UpdateOperation,
  leaseId: string,
  options: {
    epoch?: string;
    headers?: NonNullable<RequestInit['headers']>;
    serviceId?: string;
    anonymous?: boolean;
  } = {},
) {
  const {
    serviceId = harness.config.serviceId,
    epoch = String(harness.config.epoch),
    ...other
  } = options;
  return harness.call(route, {
    method: 'POST',
    body: JSON.stringify({ ...payload(harness, operation, leaseId), serviceId }),
    epoch,
    ...other,
  });
}

test(
  'a native lease requires the correct epoch, identity, credential and active shell',
  { timeout: 30_000 },
  async (t) => {
    const harness = await startTestService();
    t.after(harness.stop);
    const id = randomUUID();
    assert.equal(
      (await post(harness, 'acquire', id)).status,
      409,
      'no native shell owns the lease',
    );
    const disconnect = declare(harness);
    t.after(disconnect);
    assert.equal((await post(harness, 'acquire', id, { serviceId: randomUUID() })).status, 409);
    const stale = await post(harness, 'acquire', id, { epoch: String(harness.config.epoch - 1) });
    assert.equal(stale.status, 409);
    assert.equal(parse(ErrorEnvelopeSchema, await stale.json()).error.code, 'epoch_mismatch');
    assert.equal((await post(harness, 'acquire', id, { anonymous: true })).status, 401);
    assert.equal(
      (
        await post(harness, 'acquire', id, {
          anonymous: true,
          headers: { authorization: `Bearer ${harness.config.pluginDevToken}` },
        })
      ).status,
      401,
    );
    assert.equal(
      (await post(harness, 'acquire', id, { headers: { 'x-ai-relay': '1' } })).status,
      403,
    );
    const manifest = parse(
      RouteManifestResponseSchema,
      await (await harness.call('/v1/admin/routes')).json(),
    );
    assert.ok(
      manifest.routes.some(
        (entry: { pathPattern: string; exposure: string }) =>
          entry.pathPattern === route && entry.exposure === 'shell',
      ),
    );

    const granted = await post(harness, 'acquire', id);
    assert.equal(granted.status, 200);
    assert.deepEqual(await granted.json(), payload(harness, 'acquire', id));
    const replacement = declare(harness);
    t.after(replacement);
    assert.equal(
      (await post(harness, 'commit', id)).status,
      409,
      'new stream invalidates pending handoff',
    );
    const next = randomUUID();
    assert.equal((await post(harness, 'acquire', next)).status, 200);
    assert.equal(
      (await post(harness, 'release', id)).status,
      409,
      'an old lease cannot open admission',
    );
    assert.equal((await post(harness, 'release', next)).status, 200);
  },
);

test('a reconnected native transaction recovers a lost commit receipt and aborts a failed spawn', async (t) => {
  const harness = await startTestService();
  t.after(harness.stop);
  const first = declare(harness);
  const id = randomUUID();
  assert.equal((await post(harness, 'acquire', id)).status, 200);
  const receipt = (await (await post(harness, 'commit', id)).json()) as { rollbackToken: string };
  first();
  const reconnect = declare(harness);
  t.after(reconnect);
  assert.equal((await post(harness, 'release', id)).status, 409);
  assert.equal((await post(harness, 'acquire', randomUUID())).status, 409);
  const retry = (await (await post(harness, 'commit', id)).json()) as { rollbackToken: string };
  assert.equal(retry.rollbackToken, receipt.rollbackToken);
  const rollback = (token: string) =>
    harness.call(route, {
      method: 'POST',
      epoch: String(harness.config.epoch),
      body: JSON.stringify({ ...payload(harness, 'rollback', id), rollbackToken: token }),
    });
  assert.equal((await rollback('0'.repeat(64))).status, 409);
  assert.equal((await rollback(retry.rollbackToken)).status, 200);
  assert.equal((await post(harness, 'release', id)).status, 200);
  const next = randomUUID();
  assert.equal((await post(harness, 'acquire', next)).status, 200);
  assert.equal((await rollback(retry.rollbackToken)).status, 409);
  assert.equal((await post(harness, 'release', next)).status, 200);
});

test(
  'normal submission reserves admission before its first asynchronous read and until queued',
  { timeout: 30_000 },
  async (t) => {
    const harness = await startTestService();
    t.after(harness.stop);
    const disconnect = declare(harness);
    t.after(disconnect);
    const readStarted = Promise.withResolvers<void>();
    const allowRead = Promise.withResolvers<void>();
    const attachments = Promise.withResolvers<null>();
    const load = ConnectionStore.load.bind(ConnectionStore);
    t.mock.method(ConnectionStore, 'load', async (dir: string) => {
      readStarted.resolve();
      await allowRead.promise;
      return load(dir);
    });
    t.mock.method(AttachmentLoads.prototype, 'load', () => attachments.promise);
    const previous = process.env.AI_AGENT_TEMP_API_KEY;
    process.env.AI_AGENT_TEMP_API_KEY = 'update-quiesce-fixture';
    const operationId = randomUUID();
    const leaseId = randomUUID();
    const submission = harness.call('/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({ operationId, input: heldMessageInput('fixture'), memory: false }),
    });
    try {
      await readStarted.promise;
      assert.equal(harness.service.manager.activeRunCount(), 0);
      assert.equal((await post(harness, 'acquire', leaseId)).status, 409);
      allowRead.resolve();
      const accepted = await submission;
      assert.equal(accepted.status, 200, await accepted.clone().text());
      const { taskId, runId } = parse(SubmitTaskResponseSchema, await accepted.json());
      assert.equal(harness.service.ledger.run(taskId, runId).status, 'queued');
      assert.equal((await post(harness, 'acquire', leaseId)).status, 409);
      await harness.service.manager.cancel(taskId, runId);
    } finally {
      allowRead.resolve();
      attachments.resolve(null);
      await submission.catch(() => undefined);
      if (previous === undefined) delete process.env.AI_AGENT_TEMP_API_KEY;
      else process.env.AI_AGENT_TEMP_API_KEY = previous;
    }
  },
);

test(
  'an acquired and committed handoff rejects new work through normal shutdown',
  { timeout: 30_000 },
  async (t) => {
    const harness = await startTestService();
    t.after(harness.stop);
    const disconnect = declare(harness);
    t.after(disconnect);
    const id = randomUUID();
    const resume = harness.service.manager.pauseForDataImport();
    assert.equal((await post(harness, 'acquire', id)).status, 409, 'import is active');
    resume();

    const taskId = randomUUID();
    const runner = harness.service.manager.runnerFor(taskId);
    runner.pending.held.start();
    runner.pending.held.add('a kept follow-up');
    assert.equal((await post(harness, 'acquire', id)).status, 409, 'a held follow-up is queued');
    runner.pending.held.withdraw();
    const compacting = t.mock.method(runner, 'isCompacting', () => true);
    assert.equal((await post(harness, 'acquire', id)).status, 409, 'compaction is active');
    compacting.mock.restore();

    assert.equal((await post(harness, 'acquire', id)).status, 200);
    assert.throws(() => harness.service.manager.pauseForDataImport(), /preparing to restart/);
    await assert.rejects(
      harness.service.manager.compact(taskId, undefined),
      /preparing to restart/,
    );
    const operationId = randomUUID();
    const request = { operationId, input: heldMessageInput('racing work') };
    const submit = () =>
      harness.call('/v1/tasks', { method: 'POST', body: JSON.stringify(request) });
    assert.equal((await submit()).status, 409);
    const deliverLate = Promise.withResolvers<void>();
    const oldRelease = deliverLate.promise.then(() => post(harness, 'release', id));
    assert.equal((await post(harness, 'commit', id)).status, 200);
    deliverLate.resolve();
    assert.equal(
      (await oldRelease).status,
      409,
      'a delayed pre-commit release cannot reopen admission',
    );
    disconnect();
    assert.equal((await submit()).status, 409, 'disconnect cannot reopen committed admission');
    assert.equal(harness.service.ledger.operation(operationId), undefined);
    assert.equal(harness.service.manager.activeRunCount(), 0);
    const shutdown = await harness.call('/v1/admin/shutdown', { method: 'POST' });
    assert.equal(shutdown.status, 200);
    await harness.service.stop();
    assert.equal(harness.service.ledger.operation(operationId), undefined);
  },
);

test('renewal, expiration, stale owner and a lost committed response remain recoverable', () => {
  let now = 0;
  let owner: string | undefined = 'native-one';
  const lease = new UpdateQuiescence(
    () => owner,
    () => false,
    () => now,
  );
  const first = randomUUID();
  lease.change('acquire', first, false);
  now = UPDATE_LEASE_MS - 1;
  lease.change('renew', first, false);
  now += UPDATE_LEASE_MS - 1;
  assert.equal(lease.held(), true);
  now++;
  assert.equal(lease.held(), false);
  assert.throws(() => lease.change('commit', first, false), /no longer owned/);

  const second = randomUUID();
  lease.change('acquire', second, false);
  owner = 'native-two';
  assert.throws(() => lease.change('commit', second, false), /no longer owned/);
  lease.change('acquire', second, false);
  const rollbackToken = lease.change('commit', second, false);
  assert.ok(rollbackToken);
  now += UPDATE_LEASE_MS * 2;
  owner = undefined;
  assert.throws(() => lease.reserve(), /preparing to restart/);
  assert.throws(() => lease.change('rollback', second, false, rollbackToken), /unavailable/);
  owner = 'native-reconnected';
  assert.throws(() => lease.change('release', second, false), /no longer owned/);
  assert.equal(lease.change('commit', second, false), rollbackToken);
  assert.throws(() => lease.change('rollback', first, false, rollbackToken), /no longer owned/);
  lease.change('rollback', second, false, rollbackToken);
  const leave = lease.reserve();
  leave();
  assert.equal(lease.held(), false);
});

test('a kept message rejected by update admission is restored ahead of its successors', async () => {
  const gate = new UpdateQuiescence(
    () => 'native',
    () => false,
  );
  gate.change('acquire', randomUUID(), false);
  const acceptance = new RunAcceptance({ updateQuiescence: gate } as ConstructorParameters<
    typeof RunAcceptance
  >[0]);
  const held = new HeldQueue(() => undefined);
  held.start();
  held.add('first');
  held.add('second');
  await startHeldRun(held, randomUUID(), randomUUID(), acceptance, quiet);
  assert.deepEqual(held.state()?.followUp, ['first', 'second']);
});

test('memory consolidation reserves before its receipt and blocks update without a task run', async (t) => {
  const kit = await automationKit('2026-10-06T08:00:00Z', { defaults: false });
  t.after(() => kit.stop());
  const gate = new UpdateQuiescence(
    () => 'native',
    () => kit.service.engine.busyForUpdate(),
  );
  kit.manager.updateQuiescence = gate;
  const automation = await kit.create({ action: { kind: 'consolidateMemory' } });
  const id = randomUUID();
  const starting = kit.service.engine.runNow(automation.id);
  assert.throws(() => gate.change('acquire', id, false), /Finish active and queued/);
  await starting;
  await kit.settle();
  assert.equal(kit.ledger.data.tasks.length, 0);
  assert.equal(kit.consolidations.length, 1);
  assert.throws(() => gate.change('acquire', id, false), /Finish active and queued/);
  kit.consolidations[0]?.answer({ outcome: 'nothingNew' });
  await kit.settle();
  gate.change('acquire', id, false);
  await assert.rejects(kit.service.engine.runNow(automation.id), /preparing to restart/);
  assert.equal(kit.runs(automation.id).length, 1, 'no refused fire receipt was written');
  gate.change('release', id, false);
  await kit.service.engine.runNow(automation.id);
  await kit.settle();
  assert.equal(kit.consolidations.length, 2);
  kit.consolidations[1]?.answer({ outcome: 'nothingNew' });
  await kit.settle();
});
