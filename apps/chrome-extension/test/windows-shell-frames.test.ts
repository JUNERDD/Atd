import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const entry = fileURLToPath(new URL('../src/background/shell-frames.ts', import.meta.url));
const { outputFiles } = await build({
  entryPoints: [entry],
  platform: 'browser',
  bundle: true,
  format: 'esm',
  write: false,
  conditions: ['source'],
  plugins: [
    {
      name: 'workspace-typescript',
      setup(builder) {
        builder.onResolve({ filter: /\.js$/ }, ({ path, resolveDir }) => {
          if (!path.startsWith('.')) return;
          const source = resolve(resolveDir, path.replace(/\.js$/, '.ts'));
          return existsSync(source) ? { path: source } : undefined;
        });
      },
    },
  ],
});
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { platform: 'Win32', userAgent: 'Chrome/150' },
});
const { handleShellFrame } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
);

test('Windows routes only the page and run selected in this extension', () => {
  const opened: unknown[][] = [];
  const refused: unknown[] = [];
  const deps = {
    links: { mayHand: (run: string, tab: number) => run === 'fixture' && tab === 7 },
    translator: {
      open: (...args: unknown[]) => opened.push(args),
      refuseCapture: (conn: unknown, proof: unknown) => refused.push([conn, proof]),
    },
  };
  const scope = {
    runId: 'fixture',
    tabId: 7,
    targetId: 'owned',
    proof: 'b'.repeat(64),
    deadline: Date.now() + 2500,
    url: 'https://fixture.invalid/',
  };
  const request = { v: 1, t: 'cdp.open', conn: 'fixture-connection' };
  handleShellFrame(deps, request);
  handleShellFrame(deps, {
    ...request,
    conn: 'wrong-run',
    selection: { ...scope, runId: 'another-run' },
  });
  handleShellFrame(deps, { ...request, conn: 'wrong-tab', selection: { ...scope, tabId: 8 } });
  assert.deepEqual(opened, []);
  assert.deepEqual(refused, [
    ['wrong-run', scope.proof],
    ['wrong-tab', scope.proof],
  ]);
  handleShellFrame(deps, { ...request, selection: scope });
  assert.deepEqual(opened, [['fixture-connection', scope]]);
});

test('a Windows shell cannot open an arbitrary tab on the native channel', () => {
  const replies: unknown[] = [];
  const deps = {
    channel: { send: (message: unknown) => replies.push(message) },
    ownership: { open: () => assert.fail('unexpected tab creation') },
  };
  handleShellFrame(deps, {
    v: 1,
    t: 'tab.open',
    requestId: 'fixture',
    runId: 'r',
    url: 'https://fixture.invalid/',
  });
  assert.deepEqual(
    replies.map((frame: any) => [frame.t, frame.requestId]),
    [['tab.openFailed', 'fixture']],
  );
});
