import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from './build.mjs';

// Use the same HTTP and WebSocket server versions as the service under test.
const serviceRequire = createRequire(new URL('../../agent-service/package.json', import.meta.url));
const fastify = serviceRequire('fastify');
const websocket = serviceRequire('@fastify/websocket');
const tags = [
  'platform',
  'bridge',
  'diagnostics',
  'service',
  'unmarked-write',
  'marked-write',
  'http-404',
  'http-409',
  'http-413',
  'view',
  'plugin-navigation',
  'socket-subscribe',
  'socket-policy',
  'endpoint-close',
  'service-unavailable',
];
const expected = '/smoke-report/' + tags.join(',');
const revision = '0123456789abcdef';
const pluginPath = (id) =>
  '/v1/plugins/' + id + '/revisions/' + revision + '/surfaces/window/document';

function documentPage(tag) {
  // Only fixed fixture strings are inserted into document source.
  const value = JSON.stringify(tag);
  return (
    '<!doctype html><script>const tag=' +
    value +
    ';' +
    'addEventListener("message",e=>{if(e.source===parent && e.data==="check-document")' +
    'parent.postMessage(tag+"-alive","*")});parent.postMessage(tag,"*");</script>'
  );
}

async function fixture() {
  const service = fastify();
  const token = randomBytes(32).toString('hex');
  const serviceId = randomUUID();
  const startedAt = new Date().toISOString();
  const observations = { a: 0, b: 0, writes: 0, subscriptions: 0, invalidFrames: 0 };
  const identity = { serviceId, startedAt };
  const headers = { authorization: 'Bearer ' + token };
  await service.register(websocket, {
    options: { handleProtocols: (protocols) => protocols.has('ai.v1') && 'ai.v1' },
  });
  service.addHook('onRequest', async (request, reply) => {
    if (request.headers.authorization !== headers.authorization) {
      return reply.code(401).send({ status: 401 });
    }
    reply.header('x-service-id', serviceId).header('x-protocol-version', '1');
  });
  service.get('/v1/status', async () => ({ service: identity }));
  service.get('/v1/admin/routes', async () => ({
    epoch: 1,
    routes: [
      { method: 'GET', pathPattern: '/v1/smoke', exposure: 'renderer' },
      { method: 'POST', pathPattern: '/v1/smoke', exposure: 'renderer' },
      { method: 'GET', pathPattern: '/v1/smoke/:code', exposure: 'renderer' },
    ],
  }));
  service.get('/v1/smoke', async (request) => ({
    received: request.headers['x-relay-epoch'] === '1',
  }));
  service.post('/v1/smoke', async (request) => {
    observations.writes++;
    return { received: request.headers['x-relay-epoch'] === '1' };
  });
  service.get('/v1/smoke/:code', async (request, reply) => {
    const status = Number(request.params.code);
    if (![404, 409, 413].includes(status)) return reply.code(400).send({ status: 400 });
    return reply.code(status).send({ status });
  });
  service.get('/v1/tasks/fixture/views/fixture', async (_, reply) =>
    reply.type('text/html').send(documentPage('view-ready')),
  );
  for (const key of ['a', 'b']) {
    const id = 'fixture-' + key;
    service.get(pluginPath(id), async (_, reply) => {
      observations[key]++;
      return reply.type('text/html').send(documentPage(id));
    });
  }
  service.get('/v1/stream', { websocket: true }, (socket) => {
    socket.on('message', (data) => {
      const frame = JSON.parse(data.toString());
      if (frame.type === 'subscribe') {
        if (frame.status === true) return; // The shell's separate control connection.
        if (frame.epoch === 0 && frame.seq === 0 && frame.taskIds?.[0] === 'fixture') {
          observations.subscriptions++;
          socket.send(JSON.stringify({ type: 'summaries', epoch: 1, seq: 0, tasks: [] }));
        } else observations.invalidFrames++;
      } else if (frame.type === 'ping') socket.send('{"type":"pong"}');
      else if (!['capability.declare', 'system.proxy', 'computer.hello'].includes(frame.type)) {
        observations.invalidFrames++;
      }
    });
  });
  await service.ready();
  return { service, token, headers, identity, observations };
}

async function checkFixture() {
  // Fastify inject/injectWS exercise routes and framed data in memory, with no listener or app.
  const { service, headers, identity, observations } = await fixture();
  try {
    assert.equal((await service.inject('/v1/status')).statusCode, 401);
    const get = (url) => service.inject({ url, headers });
    assert.deepEqual((await get('/v1/status')).json().service, identity);
    assert.equal((await get('/v1/admin/routes')).json().routes.length, 3);
    for (const status of [404, 409, 413]) {
      const response = await get('/v1/smoke/' + status);
      assert.equal(response.statusCode, status);
      assert.deepEqual(response.json(), { status });
    }
    for (const key of ['a', 'b']) {
      const response = await get(pluginPath('fixture-' + key));
      assert.equal(response.statusCode, 200);
      assert.ok(response.body.includes('fixture-' + key));
      assert.equal(observations[key], 1);
    }
    const socket = await service.injectWS('/v1/stream', {
      headers: { ...headers, 'sec-websocket-protocol': 'ai.v1' },
    });
    try {
      const received = once(socket, 'message', { signal: AbortSignal.timeout(3000) });
      socket.send(JSON.stringify({ type: 'subscribe', epoch: 0, seq: 0, taskIds: ['fixture'] }));
      const [data] = await received;
      assert.deepEqual(JSON.parse(data.toString()), {
        type: 'summaries',
        epoch: 1,
        seq: 0,
        tasks: [],
      });
      assert.equal(observations.subscriptions, 1);
      assert.equal(observations.invalidFrames, 0);
    } finally {
      socket.terminate();
    }
    console.log(
      'In-memory smoke fixtures passed for HTTP identity, three status codes, two documents and stream subscription.',
    );
  } finally {
    await service.close();
  }
}

async function windowsSmoke() {
  if (process.platform !== 'win32')
    throw new Error('WebView2 smoke requires an interactive Windows desktop.');
  // Leave an existing development shell and its data untouched.
  const check =
    "try { $m=[Threading.Mutex]::OpenExisting('Local\\com.junerdd.ai.dev.instance'); $m.Dispose(); exit 19 } catch [Threading.WaitHandleCannotBeOpenedException] { exit 0 }";
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', check]);
  const layout = await build();
  const js = await readFile(new URL('./smoke-page.js', import.meta.url));
  const { service, token, identity, observations } = await fixture();
  const dir = await mkdtemp(path.join(tmpdir(), 'atd-webview-smoke-'));
  const { promise, resolve } = Promise.withResolvers();
  async function serveAsset(req, res) {
    try {
      if (req.headers.authorization) resolve({ error: 'Credential reached the renderer fixture' });
      if (req.url.startsWith('/smoke-report/') || req.url.startsWith('/smoke-failed/')) {
        resolve({ path: req.url });
        res.writeHead(204).end();
      } else if (req.url === '/fixture-observations') {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify(observations));
      } else if (req.url === '/fixture-disconnect') {
        await rm(path.join(dir, 'endpoint.json'));
        res.writeHead(204).end();
      } else if (req.url === '/smoke-page.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' }).end(js);
      } else if (req.url === '/') {
        res
          .writeHead(200, { 'content-type': 'text/html' })
          .end('<!doctype html><body><script src="/smoke-page.js"></script>');
      } else res.writeHead(404).end();
    } catch (error) {
      resolve({ error: error.message });
      res.writeHead(500).end();
    }
  }
  const assets = http.createServer((req, res) => {
    void serveAsset(req, res);
  });
  let child;
  let timer;
  try {
    await service.listen({ host: '127.0.0.1', port: 0 });
    assets.listen(0, '127.0.0.1');
    await once(assets, 'listening');
    const port = service.server.address().port;
    const { startedAt, serviceId } = identity;
    await mkdir(path.join(dir, 'auth'));
    await writeFile(
      path.join(dir, 'auth/token'),
      JSON.stringify({ version: 1, serviceId, createdAt: startedAt, token }),
    );
    await writeFile(
      path.join(dir, 'endpoint.json'),
      JSON.stringify({
        version: 1,
        ...identity,
        epoch: 1,
        host: '127.0.0.1',
        port,
        url: 'http://127.0.0.1:' + port,
        protocolVersion: '1',
        pid: process.pid,
      }),
    );
    const env = {
      ...process.env,
      AI_AGENT_DATA_DIR: dir,
      AI_RENDERER_DEV_ORIGIN: 'http://127.0.0.1:' + assets.address().port,
    };
    const exe = path.join(layout, 'Atd.exe');
    child = spawn(exe, [], { env, stdio: 'inherit' });
    const exit = once(child, 'exit').then(([code]) => ({ error: 'Shell exited with ' + code }));
    const deadline = new Promise((done) => {
      timer = setTimeout(() => done({ error: 'WebView2 smoke timed out' }), 90000);
    });
    const reply = await Promise.race([promise, exit, deadline]);
    assert.equal(reply.path, expected, reply.error || reply.path);
    assert.equal(observations.writes, 1);
    assert.equal(observations.invalidFrames, 0);
    assert.equal(observations.subscriptions, 1);
    const second = spawn(exe, [], { env, stdio: 'inherit' });
    try {
      const status = await Promise.race([once(second, 'exit').then(([code]) => code), deadline]);
      assert.equal(status, 0);
    } finally {
      if (second.pid !== undefined && second.exitCode === null && second.signalCode === null)
        second.kill();
    }
    assert.equal(child.exitCode, null);
    console.log('Passed ' + tags.length + ' WebView2 checks and single-instance activation.');
  } finally {
    clearTimeout(timer);
    if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    assets.closeAllConnections();
    if (assets.listening) await new Promise((done) => assets.close(done));
    await service.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

if (process.argv[2] === '--check-fixture') await checkFixture();
else await windowsSmoke();
