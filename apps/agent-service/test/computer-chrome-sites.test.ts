import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import {
  ComputerStatusResponseSchema,
  parse,
  type TaskActivityRequest,
  type TaskActivitySnapshot,
} from '@atd/agent-contracts';
import { AddonRegistry } from '../dist/addons/registry.js';
import { chromeSiteContent } from '../dist/computer/chrome-channel.js';
import { registerComputerRoutes } from '../dist/computer/routes.js';
import { ComputerRuntime } from '../dist/computer/runtime.js';
import { registerInvalidation } from '../dist/invalidate.js';
import { createLogger } from '../dist/logging.js';
import { activityFrame } from '../dist/stream.js';

test('legacy activity clients keep Chrome access in Atd, while capable hosts receive the exact profile and scope', () => {
  const access = {
    kind: 'computerAccess',
    targetKind: 'browser',
    targetLabel: 'Example',
    origins: ['https://example.test'],
    persistence: 'saved',
  } as const;
  const request: TaskActivityRequest = {
    kind: 'confirmation',
    requestId: 'access-request',
    revision: 2,
    createdAt: '',
    title: 'Access',
    detail: 'Read the page',
    detailClipped: false,
    askAlways: true,
    scope: { ...access, origins: [...access.origins], channel: 'chrome', profileId: 'profile-a' },
  };
  const action: TaskActivityRequest = {
    ...request,
    requestId: 'submit',
    scope: { kind: 'computerAct', bindingId: 'binding', targetLabel: 'Example', effect: 'submit' },
  };
  const snapshot: TaskActivitySnapshot = {
    serviceId: 'service',
    epoch: 1,
    revision: 1,
    hostState: 'ready',
    runs: [
      {
        taskId: 'task',
        runId: 'run',
        title: 'Read',
        source: 'conversation',
        provider: 'provider',
        status: 'awaiting_confirmation',
        startedAt: '',
        updatedAt: '',
        requests: [request, action],
      },
    ],
  };
  assert.deepEqual(activityFrame(snapshot, false).snapshot.runs[0]?.requests, [
    { ...request, scope: access },
    action,
  ]);
  assert.deepEqual(activityFrame(snapshot, true).snapshot.runs[0]?.requests, [request, action]);
});

test('Chrome switches follow committed grants across native approval, settings and profile changes', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'atd-chrome-sites-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const log = createLogger('error', null);
  const addons = await AddonRegistry.create({ dataDir, development: false, log });
  const computer = await ComputerRuntime.create({ dataDir, addons, log });
  const app = Fastify();
  t.after(() => app.close());
  const notices: string[] = [];
  registerInvalidation(app, (frame) => notices.push(frame.scope));
  registerComputerRoutes(app, computer);
  async function sites() {
    const response = await app.inject('/v1/computer?chromeSites=true');
    assert.equal(response.statusCode, 200);
    return parse(ComputerStatusResponseSchema, response.json()).chromeSiteBindingIds;
  }

  const origin = 'https://example.test';
  const content = chromeSiteContent('profile-a', origin);
  const binding = await computer.bindings.save({ content });
  assert.deepEqual(await sites(), []);
  const temporary = computer.bindings.saveTemporary(
    'manual',
    chromeSiteContent('profile-b', origin),
  );
  await computer.access.allow('manual', temporary, false);
  assert.deepEqual(await sites(), []);
  assert.deepEqual(notices, []);

  await computer.access.allow('attended', binding, true);
  assert.deepEqual(notices, ['chromeSites']);
  assert.deepEqual(await sites(), [binding.bindingId]);
  const legacy = parse(ComputerStatusResponseSchema, (await app.inject('/v1/computer')).json());
  assert.equal('chromeSiteBindingIds' in legacy, false);

  const enable = (id: string) =>
    app.inject({
      method: 'POST',
      url: '/v1/computer/chrome-sites',
      payload: { installationId: id, origin },
    });
  // Two extension enables and a native grant for A all acknowledge the same committed access.
  const result = await Promise.all([
    enable('profile-a'),
    enable('profile-a'),
    computer.access.save(binding),
  ]);
  assert.equal(result[0].statusCode, 200);
  assert.equal(result[1].statusCode, 200);
  assert.deepEqual(notices, ['chromeSites']);
  assert.equal((await enable('profile-b')).statusCode, 200);
  const second = computer.bindings
    .list()
    .find((item) => item.kind === 'browser' && item.profileId === 'profile-b');
  assert.ok(second);
  assert.deepEqual(await sites(), [binding.bindingId, second.bindingId]);
  // Revision changes revoke the old hash even though its binding remains registered.
  await computer.bindings.save({
    bindingId: binding.bindingId,
    expectedRevision: 1,
    content: { ...content, label: 'New label' },
  });
  assert.deepEqual(await sites(), [second.bindingId]);
  await assert.rejects(computer.access.save(binding));
  assert.equal(
    (await app.inject({ method: 'DELETE', url: `/v1/computer/bindings/${second.bindingId}` }))
      .statusCode,
    200,
  );
  await assert.rejects(computer.access.save(second));
  assert.deepEqual(await sites(), []);
  assert.deepEqual(notices, Array<string>(4).fill('chromeSites'));
});
