import assert from 'node:assert/strict';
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

test('a terminal proof survives an extension worker restart and unknown close cannot mint one', async () => {
  const conn = 'a'.repeat(64);
  const proof = 'b'.repeat(64);
  const stored = new Map<string, unknown>();
  const writes = Promise.withResolvers<void>();
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      storage: {
        session: {
          get: async (key: string) => ({ [key]: stored.get(key) }),
          set: async (fields: Record<string, unknown>) => {
            for (const [key, value] of Object.entries(fields)) stored.set(key, value);
            writes.resolve();
          },
        },
      },
    },
  });
  const replies: unknown[] = [];
  const translator = () =>
    new CdpTranslator({
      send: (frame: unknown) => replies.push(frame),
      debuggee: { attachedTabs: () => [] },
    });
  const original = translator();
  original.close(conn);
  assert.deepEqual(replies, []);
  original.refuseCapture(conn, proof);
  await writes.promise;
  assert.deepEqual(replies.splice(0), [{ t: 'cdp.settled', conn, proof }]);

  const afterRestart = translator();
  await afterRestart.replayCaptureReceipts();
  assert.deepEqual(replies, [{ t: 'cdp.settled', conn, proof }]);
});
