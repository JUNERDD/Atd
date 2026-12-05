import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { COMPUTER_PROTOCOL, type HostOperation, type HostReplyValue } from '@atd/agent-contracts';
import { AddonRegistry } from '../dist/addons/index.js';
import type { CallBase } from '../dist/computer/call-context.js';
import type { HostLink } from '../dist/computer/coordinator.js';
import { requestAccess } from '../dist/computer/request-access.js';
import { ComputerRuntime } from '../dist/computer/runtime.js';
import { Ledger } from '../dist/ledger.js';
import { createLogger } from '../dist/logging.js';
import { ResourceStore } from '../dist/resources.js';
import { servicePaths } from '../dist/storage.js';
import { task } from './fixtures.ts';

test('concurrent Chrome requests share one grant but open each run’s exact requested page', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'chrome-access-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const log = createLogger('error');
  const addons = await AddonRegistry.create({ dataDir, development: false, log });
  const runtime = await ComputerRuntime.create({ dataDir, log, addons });
  t.mock.method(runtime, 'ensureEngineInstalled', async () => true);
  const opened = new Map<string, Extract<HostOperation, { kind: 'openAccess' }>>();
  const origin = 'https://example.com';
  const lookups = new Map<string, number>();
  const link: HostLink = {
    id: 'fixture',
    send(frame) {
      assert.equal(frame.type, 'computer.request');
      const { envelope, op, ...identity } = frame.request;
      let value: HostReplyValue;
      switch (op.kind) {
        case 'prepareAccess':
          assert.equal(op.target.kind, 'website');
          value = {
            kind: 'accessCandidate',
            content: {
              kind: 'browser',
              channel: 'chrome',
              label: 'Example',
              profileId: 'fixture',
              allowedOrigins: [origin],
              startUrl: op.target.url,
              pageRule: { urlPrefix: origin + '/' },
            },
          };
          break;
        case 'openAccess':
          opened.set(envelope.runId, op);
          value = { kind: 'accessOpened', activated: false };
          break;
        case 'targets': {
          const { runId } = envelope;
          const count = (lookups.get(runId) ?? 0) + 1;
          lookups.set(runId, count);
          value = {
            kind: 'targets',
            refs: op.bindings.flatMap((binding) =>
              runId !== 'one' && runId !== 'two'
                ? [
                    {
                      id: `cr.${runId}.${count}`,
                      bindingId: binding.bindingId,
                      bindingRevision: binding.revision,
                      hostGeneration: 1,
                      engineGeneration: 1,
                      engine: 'chrome' as const,
                      browser: {
                        profileId: 'fixture',
                        contextId: 'c1',
                        pageId: runId === 'reassigned' && count > 1 ? 'other-page' : 'page-3',
                        navigationGeneration: 0,
                      },
                    },
                  ]
                : [],
            ),
            unavailable: [],
          };
          break;
        }
        case 'observe':
          if (envelope.runId === 'disconnected') {
            queueMicrotask(() => runtime.coordinator.disconnected(link.id));
            return true;
          }
          if (op.targetRef.id === 'cr.recovered.2') {
            value = {
              kind: 'observation',
              observation: {
                ref: {
                  id: 'o2',
                  targetRefId: op.targetRef.id,
                  version: 1,
                  capturedAt: new Date().toISOString(),
                },
                elements: [],
                capabilities: ['read'],
                title: 'Requested page',
                screenshot: { mime: 'image/png', base64: 'iVBORw0KGgo=' },
              },
            };
            break;
          }
          assert.notEqual(
            op.targetRef.id,
            'cr.reassigned.2',
            'a different page must never be observed',
          );
          queueMicrotask(() =>
            runtime.coordinator.inbound(link, {
              type: 'computer.reply',
              reply: {
                ...identity,
                ok: false,
                error: { code: 'targetChanged', message: 'The tab closed.' },
              },
            }),
          );
          return true;
        case 'act':
        case 'release':
        case 'screenContext':
        case 'screenShare':
        case 'status':
          throw new Error(`Unexpected host operation ${op.kind}`);
      }
      queueMicrotask(() =>
        runtime.coordinator.inbound(link, {
          type: 'computer.reply',
          reply: { ...identity, ok: true, value },
        }),
      );
      return true;
    },
  };
  runtime.coordinator.inbound(link, {
    type: 'computer.hello',
    host: {
      hostId: 'fixture',
      hostGeneration: 1,
      protocol: COMPUTER_PROTOCOL,
      lockHeld: true,
      profiles: [],
      unsettled: [],
    },
  });
  const { snapshot } = task('running').runs[0]!;
  const paths = servicePaths(dataDir);
  const resources = new ResourceStore(await Ledger.load(paths), paths);
  const approvals = Promise.withResolvers<void>();
  let prompts = 0;
  const gate: CallBase['gate'] = async () => {
    // Both requests matched no binding before either approval can create one.
    if (++prompts === 2) approvals.resolve();
    await approvals.promise;
    return 'once';
  };
  const request = (runId: string, url: string) =>
    requestAccess(
      {
        runtime,
        resources,
        taskId: runId,
        runId,
        executionId: 'root:' + runId,
        toolCallId: runId,
        model: { provider: 'fixture', model: 'fixture', acceptsImages: false },
        tier: 'auto',
        unattended: false,
        signal: undefined,
        snapshot,
        gate,
        log,
        audit: () => {},
      },
      { kind: 'website', browser: 'chrome', url },
      'Read the requested page.',
    );
  const first = origin + '/extension';
  const second = origin + '/app?mode=review#top';
  await Promise.all([request('one', first), request('two', second)]);
  const stored = runtime.bindings.list();
  assert.equal(stored.length, 1);
  assert.equal(opened.get('one')?.requestedUrl, first);
  assert.equal(opened.get('two')?.requestedUrl, second);
  const third = origin + '/stop';
  const released = await request('three', third);
  assert.equal(prompts, 2);
  assert.equal(opened.get('three')?.requestedUrl, third);
  for (const op of opened.values()) assert.deepEqual(op.binding, stored[0]);
  assert.deepEqual(runtime.bindings.list(), stored);
  const result = JSON.parse(released.text);
  assert.deepEqual(result.targets, []);
  assert.equal(result.unavailable[0].error.code, 'targetChanged');
  assert.equal(runtime.coordinator.target('three', 'cr.three.2'), undefined);
  await t.test('recovers one fresh observation of the same Chrome page', async () => {
    const recovered = await request('recovered', third);
    const output = JSON.parse(recovered.text);
    assert.equal(output.targets[0].targetRefId, 'cr.recovered.2');
    assert.equal(output.nextObservation.observation.targetRefId, 'cr.recovered.2');
    assert.equal(runtime.coordinator.target('recovered', 'cr.recovered.1'), undefined);
  });
  await t.test(
    'withdraws a replacement tab and a ref disconnected during observation',
    async () => {
      for (const run of ['reassigned', 'disconnected']) {
        const refused = JSON.parse((await request(run, third)).text);
        assert.deepEqual(refused.targets, []);
        assert.equal(refused.unavailable[0].error.code, 'targetChanged');
      }
      assert.equal(lookups.get('reassigned'), 2);
      assert.equal(lookups.get('disconnected'), 1);
    },
  );
});
