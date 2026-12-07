import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { hostAllowed, originAllowed } from '../dist/auth.js';
import { readEndpoint, readLocalToken, readPluginDevToken } from '../dist/config.js';
import { endpointOrigin, loopbackOrigin, windowsProcessCreated } from '../dist/local-endpoint.js';
import { withWindowsPrivateDirectory } from '../dist/windows-storage.js';
import { servicePaths } from '../dist/storage.js';

test('CLI accepts canonical local origins and fetches an approved numeric address', async () => {
  for (const [host, display] of [
    ['127.0.0.1', '127.0.0.1'],
    ['::1', '[::1]'],
    ['localhost', 'localhost'],
  ] as const) {
    const url = 'http://' + display + ':8327';
    assert.ok(endpointOrigin({ host, port: 8327, url: url + '/' }));
    assert.match(
      (await loopbackOrigin({ host, port: 8327, url })) ?? '',
      /^http:\/\/(?:127\.0\.0\.1|\[::1\]):8327$/,
    );
    assert.ok(hostAllowed(display + ':8327', host));
    assert.ok(originAllowed(url));
  }
  for (const url of [
    'https://localhost:8327',
    'http://192.0.2.1:8327',
    'http://localhost:8328',
    'http://user@localhost:8327',
    'http://localhost:8327/a',
    'http://localhost:8327/?',
    'http://localhost:8327/#',
    'http://localhost:8327/./',
    'http://127.1:8327',
    'http://localhost:8327/\n',
  ]) {
    assert.equal(endpointOrigin({ host: 'localhost', port: 8327, url }), null, url);
  }
});

test('endpoint, service, owner and token must identify the same live local instance', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-endpoint-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = servicePaths(root);
  await mkdir(path.dirname(paths.tokenFile));
  const serviceId = 'test-profile';
  const createdAt = new Date().toISOString();
  const service = { version: 1, serviceId, protocolVersion: '1', epoch: 2, createdAt };
  const token = { version: 1, serviceId, createdAt, token: 'a'.repeat(35) };
  const endpoint = {
    version: 1,
    serviceId,
    protocolVersion: '1',
    epoch: 2,
    host: '::1',
    port: 8327,
    url: 'http://[::1]:8327',
    pid: process.pid,
    startedAt: createdAt,
  };
  const owner = {
    version: 1,
    pid: process.pid,
    startedAt: createdAt,
    ...(process.platform === 'win32' && {
      processCreated: await windowsProcessCreated(process.pid),
    }),
  };
  const put = (file: string, value: unknown) => writeFile(file, JSON.stringify(value));
  const tokens = () =>
    Promise.all([
      put(paths.tokenFile, token),
      put(paths.pluginDevTokenFile, { ...token, serviceId: 'old-profile' }),
    ]);
  await Promise.all([
    put(paths.endpointFile, endpoint),
    put(paths.serviceFile, service),
    put(paths.lockFile, owner),
    process.platform === 'win32'
      ? withWindowsPrivateDirectory(path.dirname(paths.tokenFile), tokens)
      : tokens(),
  ]);
  assert.equal((await readEndpoint(root))?.url, endpoint.url);
  assert.equal(await readLocalToken(root, serviceId), token.token);
  assert.equal(await readPluginDevToken(root, serviceId), null);
  await put(paths.serviceFile, { ...service, epoch: 3 });
  assert.equal(await readEndpoint(root), null);
  await put(paths.serviceFile, service);
  await put(paths.lockFile, { ...owner, pid: process.pid + 1 });
  assert.equal(await readEndpoint(root), null);
  if (process.platform === 'win32') {
    await put(paths.lockFile, { ...owner, processCreated: '100000000' });
    assert.equal(await readEndpoint(root), null);
  }
});
