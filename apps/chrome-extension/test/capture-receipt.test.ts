import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../src/background/cdp/translator.ts', import.meta.url));
const { outputFiles } = await build({
  entryPoints: [entry],
  platform: 'browser',
  bundle: true,
  format: 'esm',
  write: false,
});
const bundle = Buffer.from(outputFiles[0].contents).toString('base64');
const { CdpTranslator } = await import(`data:text/javascript;base64,${bundle}`);

const conn = 'a'.repeat(64);
const proof = 'b'.repeat(64);
const url = 'https://fixture.invalid/selected';
const document = 'd72fc460-ecf1-4f1f-9cbb-e41d1afd7e02';
const authority = { document, live: () => true, current: async () => true };

function fixture() {
  const stored = new Map<string, unknown>();
  const replies: any[] = [];
  const dispatched: string[] = [];
  let write = async () => {};
  let read = async () => {};
  let scroll = async () => ({ scroll: 'moved' });
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      windows: { get: async () => ({ focused: true }) },
      tabs: {
        get: async () => ({ url, windowId: 1, active: true }),
        sendMessage: async (_tab: number, request: { type: string }) => {
          if (request.type === 'atd.selected-document') return { document, epoch: 0 };
          assert.equal(request.type, 'atd.selected-scroll');
          dispatched.push(request.type);
          return scroll();
        },
      },
      storage: {
        session: {
          get: async (key: string) => {
            await read();
            return { [key]: structuredClone(stored.get(key)) };
          },
          set: async (fields: Record<string, unknown>) => {
            await write();
            for (const [key, value] of Object.entries(fields))
              stored.set(key, structuredClone(value));
          },
        },
      },
    },
  });
  const translator = () =>
    new CdpTranslator({
      send: (frame: unknown) => {
        replies.push(frame);
        return true;
      },
      visibleTabs: () => [7],
      debuggee: { attachedTabs: () => [] },
    });
  return {
    translator,
    replies,
    dispatched,
    setWrite: (fn: typeof write) => {
      write = fn;
    },
    setRead: (fn: typeof read) => {
      read = fn;
    },
    setScroll: (fn: typeof scroll) => {
      scroll = fn;
    },
  };
}

function operate(translator: any, connection = conn) {
  translator.openSelected(
    connection,
    {
      tabId: 7,
      runId: 'approved',
      targetId: 'owned',
      url,
      proof,
      deadline: Date.now() + 3000,
    },
    authority,
  );
  translator.message(
    connection,
    JSON.stringify({
      id: 1,
      method: 'Atd.scrollSelected',
      params: { direction: 'left', document, deadline: Date.now() + 2500 },
    }),
  );
}

test('completed operation replays its terminal receipt after restart without re-execution', async () => {
  const f = fixture();
  const original = f.translator();
  await original.restoreCaptureReceipts();
  original.close(conn);
  assert.deepEqual(f.replies, []);
  operate(original);
  await setImmediate();
  assert.deepEqual(f.dispatched, ['atd.selected-scroll']);
  assert.equal(f.replies.filter((frame) => frame.t === 'cdp').length, 1);
  assert.deepEqual(f.replies.at(-1), { t: 'cdp.settled', conn, proof });
  f.replies.length = 0;

  const afterRestart = f.translator();
  await afterRestart.restoreCaptureReceipts();
  afterRestart.replayCaptureReceipts();
  operate(afterRestart);
  await setImmediate();
  assert.deepEqual(f.dispatched, ['atd.selected-scroll']);
  assert.deepEqual(f.replies, [
    { t: 'cdp.settled', conn, proof },
    { t: 'cdp.settled', conn, proof },
  ]);
});

test('a restored in-flight ID neither executes again nor manufactures a terminal receipt', async () => {
  const f = fixture();
  const entered = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<{ scroll: string }>();
  f.setScroll(() => {
    entered.resolve();
    return reply.promise;
  });
  const original = f.translator();
  await original.restoreCaptureReceipts();
  operate(original);
  await entered.promise;

  const restarted = f.translator();
  await restarted.restoreCaptureReceipts();
  operate(restarted);
  restarted.close(conn);
  await setImmediate();
  assert.deepEqual(f.dispatched, ['atd.selected-scroll']);
  assert.deepEqual(f.replies, []);
  original.close(conn);
  reply.resolve({ scroll: 'moved' });
  await setImmediate();
  assert.deepEqual(f.replies, [{ t: 'cdp.settled', conn, proof }]);
});

test('receipt restore and writes gate admission, and only canonical connection IDs work', async () => {
  const f = fixture();
  const restoration = Promise.withResolvers<void>();
  f.setRead(() => restoration.promise);
  const loading = f.translator();
  const restored = loading.restoreCaptureReceipts();
  operate(loading);
  await setImmediate();
  assert.deepEqual(f.dispatched, []);
  restoration.resolve();
  await restored;
  for (const invalid of ['short', 'A'.repeat(64), conn + '\n', 7])
    operate(loading, invalid as string);
  const rejected = Promise.withResolvers<void>();
  f.setWrite(() => rejected.promise);
  operate(loading);
  await setImmediate();
  assert.deepEqual(f.dispatched, []);
  rejected.reject(new Error('synthetic storage write denial'));
  await setImmediate();
  assert.deepEqual(f.dispatched, []);
  assert.deepEqual(f.replies, []);

  f.setRead(async () => {
    throw new Error('synthetic storage read denial');
  });
  const unreadable = f.translator();
  await unreadable.restoreCaptureReceipts();
  operate(unreadable);
  await setImmediate();
  assert.deepEqual(f.dispatched, []);
  assert.deepEqual(f.replies, []);
});

for (const source of ['finish', 'refuse'] as const) {
  for (const outcome of ['success', 'failure'] as const) {
    test(`${source} cannot replay a terminal receipt before its storage write returns ${outcome}`, async () => {
      const f = fixture();
      const translator = f.translator();
      await translator.restoreCaptureReceipts();
      const workStarted = Promise.withResolvers<void>();
      const workResult = Promise.withResolvers<{ scroll: string }>();
      if (source === 'finish') {
        f.setScroll(() => {
          workStarted.resolve();
          return workResult.promise;
        });
        operate(translator);
        await workStarted.promise;
      }

      const writeStarted = Promise.withResolvers<void>();
      const writeResult = Promise.withResolvers<void>();
      f.setWrite(() => {
        writeStarted.resolve();
        return writeResult.promise;
      });
      if (source === 'finish') workResult.resolve({ scroll: 'moved' });
      else translator.refuseCapture(conn, proof);
      await writeStarted.promise;
      const receipts = () => f.replies.filter((frame) => frame.t === 'cdp.settled');
      translator.close(conn);
      translator.replayCaptureReceipts();
      translator.refuseCapture(conn, proof);
      assert.deepEqual(receipts(), []);

      if (outcome === 'success') writeResult.resolve();
      else writeResult.reject(new Error('synthetic terminal write denial'));
      await setImmediate();
      const terminal = { t: 'cdp.settled', conn, proof };
      assert.deepEqual(receipts(), outcome === 'success' ? [terminal] : []);

      const restarted = f.translator();
      await restarted.restoreCaptureReceipts();
      restarted.replayCaptureReceipts();
      assert.deepEqual(receipts(), outcome === 'success' ? [terminal, terminal] : []);
    });
  }
}
