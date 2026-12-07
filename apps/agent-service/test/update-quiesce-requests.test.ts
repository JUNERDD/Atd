import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import {
  parse,
  ShellCallFrameSchema,
  ShellPresentFrameSchema,
  type ShellCallFrame,
  type ShellPresentFrame,
} from '@atd/agent-contracts';
import type { PermissionRequestDraft } from '../dist/confirms.js';
import type { UpdateOperation } from '../dist/update-quiescence.js';
import { startTestService } from './service-harness.ts';

async function fixture(t: TestContext, receive: (frame: unknown) => void = () => undefined) {
  const harness = await startTestService();
  const { service, config, call } = harness;
  const link = {
    id: randomUUID(),
    send: (frame: unknown) => {
      receive(frame);
      return true;
    },
  };
  service.shellHost.declare(link, {
    type: 'capability.declare',
    modules: [{ module: 'files', ops: ['files.import'] }],
  });
  t.after(async () => {
    service.shellHost.disconnected(link.id);
    await harness.stop();
  });
  const leaseId = randomUUID();
  return {
    service,
    link,
    call,
    update: (operation: UpdateOperation, rollbackToken?: string) =>
      call('/v1/admin/update-quiesce', {
        method: 'POST',
        epoch: String(config.epoch),
        body: JSON.stringify({ operation, leaseId, serviceId: config.serviceId, rollbackToken }),
      }),
  };
}

function frameOfType(frame: unknown, type: string): boolean {
  return typeof frame === 'object' && frame !== null && 'type' in frame && frame.type === type;
}

test(
  'confirmation admission covers the ledger write, and replies can settle existing requests',
  { timeout: 30_000 },
  async (t) => {
    const { service, call, update } = await fixture(t);
    const beforePersist = Promise.withResolvers<void>();
    const persist = Promise.withResolvers<void>();
    const listed = Promise.withResolvers<void>();
    const change = service.ledger.change.bind(service.ledger);
    const gate = t.mock.method(
      service.ledger,
      'change',
      async (mutate: Parameters<typeof change>[0]) => {
        beforePersist.resolve();
        await persist.promise;
        return change(mutate);
      },
    );
    const draft = {
      kind: 'input',
      taskId: randomUUID(),
      runId: randomUUID(),
      executionId: 'root:fixture',
      toolCallId: 'ask-fixture',
      title: 'Fixture question',
      options: [],
    } satisfies PermissionRequestDraft;
    const controller = new AbortController();
    const answer = service.confirms.request(draft, controller.signal, { listed: listed.resolve });
    void answer.catch(() => undefined);
    try {
      await beforePersist.promise;
      assert.equal(service.confirms.pending().length, 0);
      assert.equal(
        (await update('acquire')).status,
        409,
        'request is ahead of the update on the ledger queue',
      );
      persist.resolve();
      await listed.promise;
      assert.equal(
        (await update('acquire')).status,
        409,
        'persisted unanswered prompt is still active',
      );
      const [request] = service.confirms.pending();
      assert.ok(request);
      const reply = await call('/v1/confirms', {
        method: 'POST',
        body: JSON.stringify({
          requestId: request.id,
          revision: request.revision,
          answer: { answer: 'fixture' },
        }),
      });
      assert.equal(reply.status, 200);
      assert.deepEqual(await answer, { answer: 'fixture' });

      assert.equal((await update('acquire')).status, 200);
      await assert.rejects(service.confirms.request(draft), /preparing to restart/);
      assert.equal(service.confirms.pending().length, 0);
      const pending = t.mock.method(service.confirms, 'busyForUpdate', () => true);
      assert.equal(
        (await update('commit')).status,
        409,
        'commit independently checks for newly pending work',
      );
      pending.mock.restore();
      assert.equal((await update('release')).status, 200, 'matching abort remains available');
    } finally {
      persist.resolve();
      controller.abort();
      gate.mock.restore();
    }
  },
);

test(
  'a shell capability blocks the lease while outstanding and does not start under a lease',
  { timeout: 30_000 },
  async (t) => {
    const framed = Promise.withResolvers<ShellCallFrame>();
    let sent = 0;
    const { service, link, update } = await fixture(t, (frame) => {
      if (!frameOfType(frame, 'capability.call')) return;
      sent++;
      framed.resolve(parse(ShellCallFrameSchema, frame));
    });
    const invoke = () =>
      service.capabilityLayer.broker.invoke(
        {
          kind: 'task',
          taskId: 'fixture-task',
          runId: 'fixture-run',
          toolCallId: randomUUID(),
          gate: async () => 'once',
          unattended: () => false,
          audit: () => undefined,
        },
        'files.import',
        {},
      );
    const result = invoke();
    void result.catch(() => undefined);
    const { call } = await framed.promise;
    assert.equal(service.manager.activeRunCount(), 0);
    assert.equal((await update('acquire')).status, 409);
    const value = { files: [], failures: [] };
    service.shellHost.reply(link, { type: 'capability.reply', id: call.id, ok: true, value });
    assert.deepEqual(await result, value);
    assert.equal((await update('acquire')).status, 200);
    await assert.rejects(invoke(), {
      code: 'capability_unavailable',
      message: /preparing to restart/,
    });
    assert.equal(sent, 1);
    assert.equal((await update('release')).status, 200);
  },
);

test(
  'an external native approval blocks handoff and cannot pop up after update admission',
  { timeout: 30_000 },
  async (t) => {
    const framed = Promise.withResolvers<ShellPresentFrame>();
    let sent = 0;
    const { service, link, call, update } = await fixture(t, (frame) => {
      if (!frameOfType(frame, 'shell.present')) return;
      sent++;
      framed.resolve(parse(ShellPresentFrameSchema, frame));
    });
    const ask = () => call('/v1/admin/approvals/mcp/fixture/request', { method: 'POST' });
    const response = ask();
    void response.catch(() => undefined);
    const frame = await framed.promise;
    assert.equal(
      service.shellHost.pending().length,
      0,
      'external requests are outside task call status',
    );
    assert.equal((await update('acquire')).status, 409);
    service.shellHost.presenter.presented(link, {
      type: 'shell.presented',
      id: frame.id,
      result: { approved: false, reason: 'unavailable' },
    });
    const answered = await response;
    assert.equal(answered.status, 200);
    assert.deepEqual(await answered.json(), {
      shown: true,
      result: { approved: false, reason: 'unavailable' },
    });
    assert.equal((await update('acquire')).status, 200);
    assert.equal((await ask()).status, 409);
    assert.equal(sent, 1);
    const committed = await update('commit');
    assert.equal(committed.status, 200);
    const token = await rollbackTokenOf(committed);
    assert.equal((await update('release')).status, 409);
    assert.equal((await update('rollback', token)).status, 200);
  },
);

async function rollbackTokenOf(response: Response): Promise<string> {
  const body = await response.json();
  assert.ok(body !== null && typeof body === 'object' && 'rollbackToken' in body);
  assert.ok(typeof body.rollbackToken === 'string');
  assert.match(body.rollbackToken, /^[a-f0-9]{64}$/);
  return body.rollbackToken;
}

test(
  'a lost commit receipt can be retried without reopening admission before a failed spawn',
  { timeout: 30_000 },
  async (t) => {
    const { update, service, call } = await fixture(t);
    assert.equal((await update('acquire')).status, 200);
    const discarded = await update('commit');
    assert.equal(discarded.status, 200);
    const retry = await update('commit');
    assert.equal(retry.status, 200);
    const token = await rollbackTokenOf(retry);
    assert.equal(
      token,
      await rollbackTokenOf(discarded),
      'a retry returns the original commit receipt',
    );
    assert.equal((await update('rollback', '0'.repeat(64))).status, 409);
    const newOwner = randomUUID();
    service.shellHost.declare(
      { id: newOwner, send: () => true },
      { type: 'capability.declare', modules: [] },
    );
    assert.equal(
      (await update('release')).status,
      409,
      'a replacement control stream cannot release committed admission',
    );
    service.shellHost.disconnected(newOwner);
    assert.throws(() => service.manager.pauseForDataImport(), /preparing to restart/);
    const rolledBack = await update('rollback', token);
    assert.equal(rolledBack.status, 200);
    const receipt = await rolledBack.json();
    assert.ok(receipt !== null && typeof receipt === 'object');
    assert.equal('rollbackToken' in receipt, false, 'ordinary replies carry no commit authority');
    const resume = service.manager.pauseForDataImport();
    resume();
    assert.equal((await update('rollback', token)).status, 409);
    const status = await call('/v1/status');
    assert.equal(status.status, 200);
  },
);
