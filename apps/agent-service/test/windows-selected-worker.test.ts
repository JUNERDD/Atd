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
const jpeg = Buffer.from('ffd8ffc00008080001000103ffd9', 'hex').toString('base64');

function scroll(deadline = Date.now() + 4_000) {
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
  let gotCommand: () => void;
  const received = new Promise<void>((accept) => {
    gotCommand = accept;
  });
  server.on('upgrade', (request, socket, head) => {
    requests.push({ url: request.url, origin: request.headers.origin });
    if (request.url !== path || request.headers.origin !== undefined) return socket.destroy();
    sockets.handleUpgrade(request, socket, head, (client) => {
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
  return { url: 'ws://127.0.0.1:' + port + path, path, requests, commands, received };
}

function start(context: TestContext, url: string) {
  const child = spawn(process.execPath, [worker], {
    cwd: dirname(worker),
    env: {
      ATD_BROWSER_CHANNEL: 'windows-selected',
      ATD_CDP_WS: url,
      ...(process.env['SystemRoot'] ? { SystemRoot: process.env['SystemRoot'] } : {}),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  context.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  });
  let stdout = '';
  let stderr = '';
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text));
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  const result = once(child, 'close').then(([status]) => ({ status, stdout, stderr }));
  return { child, result };
}

async function run(context: TestContext, url: string, command: object) {
  const { child, result } = start(context, url);
  child.stdin.write(JSON.stringify(command) + '\n');
  return result;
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
      const command = scroll();
      const result = await run(t, ws.url, command);
      assert.deepEqual(result, { status: 0, stdout: JSON.stringify(response) + '\n', stderr: '' });
      assert.deepEqual(ws.commands, [command]);
    }
  },
);

test(
  'expired, overbroad, and multiple actions fail before connecting',
  { timeout: 10_000 },
  async (t) => {
    const ws = await fixture(t);
    assertRefused(await run(t, ws.url, scroll(Date.now() - 1)));
    assertRefused(await run(t, ws.url, scroll(Date.now() + 60_000)));
    assertRefused(
      await run(t, ws.url, { id: 1, method: 'Page.captureScreenshot', params: { clip: {} } }),
    );
    assertRefused(await run(t, ws.url, { id: 1, method: 'Runtime.evaluate', params: {} }));
    const { child, result } = start(t, ws.url);
    child.stdin.write((JSON.stringify(screenshot) + '\n').repeat(2));
    assertRefused(await result);
    assert.deepEqual(ws.requests, []);
  },
);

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
  'stdin EOF and deadline expiry close an outstanding selected connection',
  { timeout: 10_000 },
  async (t) => {
    const ws = await fixture(t);
    const { child, result } = start(t, ws.url);
    child.stdin.write(JSON.stringify(screenshot) + '\n');
    await ws.received;
    child.stdin.end();
    assertRefused(await result);
    assert.deepEqual(ws.commands, [screenshot]);

    const expiring = await fixture(t);
    const command = scroll(Date.now() + 1_800);
    const expired = await run(t, expiring.url, command);
    assertRefused(expired);
    assert.deepEqual(expiring.commands, [command]);
  },
);
