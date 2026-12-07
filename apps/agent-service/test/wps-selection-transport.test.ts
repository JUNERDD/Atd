import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from '@atd/agent-contracts';
import { Type } from 'typebox';
import { WpsSelectionTransport } from '../dist/wps-selection/transport.js';

test('the live transport only returns handles for fresh cells after the requesting gesture', async (t) => {
  const data = await mkdtemp(path.join(tmpdir(), 'atd-wps-window-'));
  const root = fileURLToPath(new URL('../addons/wps-selection/', import.meta.url));
  const controller = new AbortController();
  let transport: WpsSelectionTransport | undefined;
  try {
    transport = await WpsSelectionTransport.open(data, {
      index: path.join(root, 'index.html'),
      script: path.join(root, 'main.js'),
      ribbon: path.join(root, 'ribbon.xml'),
    });
    const html = await (await fetch(transport.url + 'index.html')).text();
    const revision = /atd-selection-revision" content="([a-f0-9]{64})"/.exec(html)?.[1];
    assert.ok(revision);
    const sse = await fetch(transport.url + 'control?instance=test&revision=' + revision, {
      signal: controller.signal,
    });
    const reader = sse.body?.getReader();
    assert.ok(reader);
    await reader.read();
    // Drive the 100 ms live-request deadline separately from loopback scheduling.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const Command = Type.Object({ requestId: Type.String() });
    const samples = [
      { kind: 'cells', age: 0, gestureAge: 10, valid: true },
      { kind: 'cells', age: 200, gestureAge: 10, valid: false },
      { kind: 'cells', age: 3000, gestureAge: 3100, valid: false },
      { kind: 'clear', age: 0, gestureAge: 10, valid: false },
      { kind: 'context', age: 0, gestureAge: 10, valid: false },
    ];
    for (const { kind, age, gestureAge, valid } of samples) {
      const now = Date.now();
      const pending: ReturnType<WpsSelectionTransport['snapshot']> = transport.snapshot(
        now - gestureAge,
      );
      const frame = new TextDecoder().decode((await reader.read()).value).trim();
      const command = parse(Command, JSON.parse(frame.slice('data: '.length)));
      const sent = {
        instance: 'test',
        sequence: 1,
        occurredAt: now - age,
        kind,
        windowTitle: 'Workbook',
        windowHandle: 91,
        hasContent: true,
      };
      const reply = await fetch(transport.url + 'selection', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: command.requestId, event: sent }),
      });
      assert.equal(reply.status, 204);
      const snapshot = await pending;
      assert.ok(snapshot);
      assert.equal(snapshot.event.windowHandle, valid ? 91 : undefined);
      assert.equal(snapshot.event.hasContent, valid);
      assert.equal(transport.event?.windowHandle, undefined);
    }
    const unanswered = transport.snapshot(Date.now());
    t.mock.timers.tick(100);
    assert.equal(await unanswered, null);
  } finally {
    t.mock.timers.reset();
    controller.abort();
    await transport?.close();
    await rm(data, { recursive: true, force: true });
  }
});
