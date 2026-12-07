import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
    loader: 'ts',
    contents: `
      export { NativeChannel } from './background/native.ts';
      export { DiagRecorder } from './diagnostics/recorder.ts';
    `,
  },
  platform: 'browser',
  bundle: true,
  format: 'esm',
  write: false,
  define: { 'import.meta.env.MODE': JSON.stringify('dev') },
});

const bundle = Buffer.from(outputFiles[0].contents).toString('base64');
const privateOrigin = 'https://personal-fixture.invalid';

async function fixture(platform: string) {
  const wire: any[] = [];
  const port = {
    onMessage: { addListener: () => {} },
    onDisconnect: { addListener: () => {} },
    postMessage: (message: unknown) => wire.push(structuredClone(message)),
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { platform, userAgent: 'Chrome/150' },
  });
  const restored = {
    nextSeq: 2,
    dropped: 5,
    entries: [
      {
        seq: 1,
        extTs: privateOrigin,
        surface: 'background',
        level: 'warn',
        cat: 'native',
        code: 'send_failed',
        msg: `send error from ${privateOrigin}`,
        origin: privateOrigin,
        tabId: 23,
        runId: 'private-run',
        cdpSession: 'private-session',
        targetId: 'private-target',
      },
    ],
  };
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: { connectNative: () => port },
      storage: {
        local: { get: async () => ({}) },
        session: { get: async () => ({ 'atd.diag': restored }), set: async () => {} },
      },
    },
  });
  const { NativeChannel, DiagRecorder } = await import(
    `data:text/javascript;base64,${bundle}#${platform}`
  );
  const native = new NativeChannel({
    hello: async () => ({ t: 'hello' }),
    frame: () => {},
    closed: () => {},
  });
  native.connect();
  await setImmediate();
  const diagnostics = new DiagRecorder((frame: unknown) => native.send(frame));
  await diagnostics.restore();
  diagnostics.recordContentEvent(31, privateOrigin, {
    type: 'diag.event',
    level: 'warn',
    cat: 'native',
    code: 'send_failed',
    msg: 'personal title, private-frame',
  });
  diagnostics.recordBackground({
    level: 'warn',
    cat: 'ownership',
    code: 'tab_handed',
    tabId: 31,
    msg: 'private-frame',
    origin: privateOrigin,
  });
  diagnostics.recordBackground({
    level: 'error',
    cat: 'boot',
    code: 'restore_failed',
    msg: `trace including ${privateOrigin}/private, title personal title and ID 31`,
    runId: 'private-run',
    tabId: 31,
    targetId: 'private-target',
  });
  diagnostics.setPaired(true);
  assert.equal(diagnostics.flushNow(), 1);
  return { wire, diagnostics, native };
}

test('the Windows native port receives fixed diagnostic states without page identifiers or text', async () => {
  const { wire, diagnostics, native } = await fixture('Win32');
  assert.equal(native.send({ t: 'site.set', origin: privateOrigin, allowed: true }), false);
  assert.equal(
    wire.some((frame) => frame.t === 'site.set'),
    false,
  );
  const batch = wire.find((frame) => frame.t === 'diag.batch');
  assert.equal(batch.v, 1);
  assert.equal(batch.dropped, undefined);
  assert.deepEqual(
    batch.entries.map(({ seq, extTs, ...state }) => {
      assert.ok(Number.isInteger(seq));
      assert.match(extTs, /^\d{4}-\d{2}-\d{2}T/);
      return state;
    }),
    [
      {
        surface: 'background',
        level: 'warn',
        cat: 'native',
        code: 'send_failed',
        msg: 'Could not send to the native host',
      },
      {
        surface: 'background',
        level: 'error',
        cat: 'boot',
        code: 'restore_failed',
        msg: 'Could not restore extension state',
      },
    ],
  );

  diagnostics.recordContentEvent(31, privateOrigin, {
    type: 'diag.event',
    level: 'warn',
    cat: 'native',
    code: 'send_failed',
    msg: 'unselected content',
  });
  diagnostics.flushNow();
  assert.equal(wire.filter((frame) => frame.t === 'diag.batch').length, 1);
  assert.equal(diagnostics.size, 0);
});

test('the macOS native port retains its existing diagnostic forwarding', async () => {
  const { wire, native } = await fixture('MacIntel');
  assert.equal(native.send({ t: 'site.set', origin: privateOrigin, allowed: true }), true);
  assert.equal(
    wire.some((frame) => frame.t === 'site.set'),
    true,
  );
  const batch = wire.find((frame) => frame.t === 'diag.batch');
  assert.equal(batch.dropped, 5);
  assert.equal(batch.entries.length, 4);
  assert.equal(batch.entries[0].origin, privateOrigin);
  assert.equal(batch.entries[0].tabId, 23);
  assert.equal(batch.entries[1].surface, 'content');
  assert.equal(batch.entries[1].tabId, 31);
});
