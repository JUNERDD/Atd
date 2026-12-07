import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { WebSocket, WebSocketServer } from 'ws';

const worker = process.env['ATD_TEST_PACKED_BROWSER_WORKER']
  ? resolve(process.env['ATD_TEST_PACKED_BROWSER_WORKER'])
  : fileURLToPath(new URL('../dist/computer/worker/server.js', import.meta.url));
const require = createRequire(import.meta.url);
const { wsServer: WsServer } = createRequire(require.resolve('playwright-core/package.json'))(
  './lib/utilsBundle.js',
) as { wsServer: typeof WebSocketServer };
const screenshot = { id: 1, method: 'Page.captureScreenshot', params: {} };
const document = 'ef670033-64ae-4cd4-bfb7-5473c50d8389';
const refused = {
  id: 1,
  error: { code: -32000, message: 'The selected page could not be captured.' },
};
const clockStart = 1_800_000_000_000;
const clockPreload = fileURLToPath(
  new URL('./fixtures/windows-selected-clock.cjs', import.meta.url),
);
const jpeg = Buffer.from('ffd8ffc00008080001000103ffd9', 'hex').toString('base64');

function scroll(deadline: number) {
  return { id: 1, method: 'Atd.scrollSelected', params: { direction: 'up', document, deadline } };
}

async function portOf(context: TestContext, server: Server): Promise<number> {
  context.after(async () => {
    const closed = new Promise<void>((done) => server.close(() => done()));
    server.closeAllConnections();
    await closed;
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  return address.port;
}

async function fixture(context: TestContext, reply?: (socket: WebSocket) => void) {
  const path = '/devtools/browser/' + randomBytes(32).toString('hex');
  const requests: { url: string | undefined; origin: string | undefined }[] = [];
  const commands: unknown[] = [];
  const server = createServer();
  const sockets = new WsServer({ noServer: true, maxPayload: 256, perMessageDeflate: false });
  const { promise: received, resolve: gotCommand } = Promise.withResolvers<void>();
  const { promise: disconnected, resolve: closedSocket } = Promise.withResolvers<void>();
  server.on('upgrade', (request, socket, head) => {
    requests.push({ url: request.url, origin: request.headers.origin });
    if (request.url !== path || request.headers.origin !== undefined) return socket.destroy();
    sockets.handleUpgrade(request, socket, head, (client) => {
      client.once('close', closedSocket);
      client.on('message', (data, binary) => {
        assert.equal(binary, false);
        assert(Buffer.isBuffer(data));
        commands.push(JSON.parse(data.toString('utf8')));
        gotCommand();
        reply?.(client);
      });
    });
  });
  context.after(async () => {
    for (const client of sockets.clients) client.terminate();
    await new Promise<void>((done) => sockets.close(() => done()));
  });
  const port = await portOf(context, server);
  return {
    url: 'ws://127.0.0.1:' + port + path,
    path,
    requests,
    commands,
    received,
    disconnected,
    connected: () => sockets.clients.size,
  };
}

function start(context: TestContext, url: string, clocked = false) {
  const args = clocked
    ? ['--disable-warning=ExperimentalWarning', '--require', clockPreload, worker]
    : [worker];
  const child = spawn(process.execPath, args, {
    cwd: dirname(worker),
    env: {
      ATD_BROWSER_CHANNEL: 'windows-selected',
      ATD_CDP_WS: url,
      ...(clocked ? { ATD_TEST_WORKER_CLOCK_MS: String(clockStart) } : {}),
      ...(process.env['SystemRoot'] ? { SystemRoot: process.env['SystemRoot'] } : {}),
    },
    stdio: ['pipe', 'pipe', 'pipe', clocked ? 'ipc' : 'ignore'],
  });
  context.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  });
  let stdout = '';
  let stderr = '';
  const { stdin, stdout: output, stderr: errors } = child;
  assert(stdin && output && errors);
  stdin.on('error', () => {});
  output.setEncoding('utf8').on('data', (text: string) => (stdout += text));
  errors.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  const result = once(child, 'close').then(([status]) => ({ status, stdout, stderr }));
  return { child, stdin, result };
}

async function run(context: TestContext, url: string, command: object) {
  const { stdin, result } = start(context, url);
  stdin.write(JSON.stringify(command) + '\n');
  return result;
}

async function startClocked(context: TestContext, url: string) {
  const session = start(context, url, true);
  const ready = once(session.child, 'message').then(([message]) => message);
  assert.deepEqual(await ready, { now: clockStart });
  let now = clockStart;
  return {
    ...session,
    async advance(milliseconds: number) {
      const ack = once(session.child, 'message').then(([message]) => message);
      session.child.send({ advance: milliseconds });
      now += milliseconds;
      assert.deepEqual(await ack, { now });
    },
  };
}

function assertRefused(result: { status: unknown; stdout: string; stderr: string }) {
  assert.deepEqual(result, {
    status: 1,
    stdout: '',
    stderr: 'The selected Windows browser operation did not complete.\n',
  });
}

test(
  'packed selected mode sends one screenshot and returns the document-bound JPEG',
  { timeout: 10_000 },
  async (t) => {
    const response = { id: 1, result: { data: jpeg, document } };
    const ws = await fixture(t, (socket) => socket.send(JSON.stringify(response)));
    const result = await run(t, ws.url, screenshot);
    assert.deepEqual(result, { status: 0, stdout: JSON.stringify(response) + '\n', stderr: '' });
    assert.deepEqual(ws.requests, [{ url: ws.path, origin: undefined }]);
    assert.deepEqual(ws.commands, [screenshot]);
  },
);

test(
  'selected scroll reports a movement, boundary, or refusal without another command',
  { timeout: 10_000 },
  async (t) => {
    for (const response of [
      { id: 1, result: { scroll: 'moved' } },
      { id: 1, result: { scroll: 'boundary' } },
      { id: 1, result: { scroll: 'refused' } },
      refused,
    ]) {
      const ws = await fixture(t, (socket) => socket.send(JSON.stringify(response)));
      const command = scroll(clockStart + 4_000);
      const session = await startClocked(t, ws.url);
      session.stdin.write(JSON.stringify(command) + '\n');
      assert.deepEqual(await session.result, {
        status: 0,
        stdout: JSON.stringify(response) + '\n',
        stderr: '',
      });
      assert.deepEqual(ws.commands, [command]);
    }
  },
);

test('overbroad and multiple actions fail before connecting', { timeout: 10_000 }, async (t) => {
  const ws = await fixture(t);
  assertRefused(await run(t, ws.url, scroll(Date.now() + 60_000)));
  assertRefused(
    await run(t, ws.url, { id: 1, method: 'Page.captureScreenshot', params: { clip: {} } }),
  );
  assertRefused(await run(t, ws.url, { id: 1, method: 'Runtime.evaluate', params: {} }));
  const { stdin, result } = start(t, ws.url);
  stdin.write((JSON.stringify(screenshot) + '\n').repeat(2));
  assertRefused(await result);
  assert.deepEqual(ws.requests, []);
});

test(
  'worker rejects altered loopback URLs and does not follow redirects',
  { timeout: 10_000 },
  async (t) => {
    const ws = await fixture(t);
    assertRefused(await run(t, ws.url.replace('127.0.0.1', 'localhost'), screenshot));
    assertRefused(await run(t, ws.url + '?same=1', screenshot));
    assertRefused(await run(t, ws.url + '\n', screenshot));
    assertRefused(
      await run(t, ws.url.replace('/devtools/browser/', '/devtools/page/'), screenshot),
    );
    assertRefused(await run(t, ws.url.slice(0, -1) + 'F', screenshot));
    let gotRedirect = false;
    const redirect = createServer((_request, response) => {
      gotRedirect = true;
      response.writeHead(302, { location: ws.url.replace(/^ws:/, 'http:') }).end();
    });
    const port = await portOf(t, redirect);
    assertRefused(await run(t, 'ws://127.0.0.1:' + port + ws.path, screenshot));
    assert.equal(gotRedirect, true);
    assert.deepEqual(ws.requests, []);
  },
);

test(
  'worker rejects wrong-ID, oversized, binary and unbound browser replies',
  { timeout: 10_000 },
  async (t) => {
    for (const frame of [
      JSON.stringify({ id: 2, result: { data: jpeg, document } }),
      JSON.stringify({ id: 1, result: { data: 'q'.repeat(1_700_000), document } }),
      Buffer.from(JSON.stringify({ id: 1, result: { data: jpeg, document } })),
      JSON.stringify({ id: 1, result: { data: jpeg, document, url: 'https://example.invalid/' } }),
    ]) {
      const ws = await fixture(t, (socket) => socket.send(frame));
      assertRefused(await run(t, ws.url, screenshot));
      assert.deepEqual(ws.commands, [screenshot]);
    }
  },
);

test(
  'stdin EOF closes an outstanding selected connection without a retry',
  { timeout: 10_000 },
  async (t) => {
    const ws = await fixture(t);
    const { stdin, result } = start(t, ws.url);
    stdin.write(JSON.stringify(screenshot) + '\n');
    await ws.received;
    stdin.end();
    assertRefused(await result);
    await ws.disconnected;
    assert.deepEqual(ws.requests, [{ url: ws.path, origin: undefined }]);
    assert.deepEqual(ws.commands, [screenshot]);
  },
);

test(
  'a selected scroll expires in flight after exactly one command and no response',
  { timeout: 10_000 },
  async (t) => {
    const ws = await fixture(t);
    const session = await startClocked(t, ws.url);
    const grant = 1_800;
    const command = scroll(clockStart + grant);
    session.stdin.write(JSON.stringify(command) + '\n');
    await ws.received;

    await session.advance(grant - 1);
    assert.equal(session.child.exitCode, null);
    assert.equal(ws.connected(), 1);
    assert.deepEqual(ws.commands, [command]);

    await session.advance(1);
    assertRefused(await session.result);
    await ws.disconnected;
    assert.deepEqual(ws.requests, [{ url: ws.path, origin: undefined }]);
    assert.deepEqual(ws.commands, [command]);
  },
);

test(
  'a scroll that reaches the worker after its deadline sends no command and opens no socket',
  { timeout: 10_000 },
  async (t) => {
    const ws = await fixture(t);
    const grant = 1_800;
    const command = scroll(clockStart + grant);
    const session = await startClocked(t, ws.url);

    await session.advance(grant + 1);
    session.stdin.write(JSON.stringify(command) + '\n');
    assertRefused(await session.result);
    assert.deepEqual(ws.requests, []);
    assert.deepEqual(ws.commands, []);
  },
);
