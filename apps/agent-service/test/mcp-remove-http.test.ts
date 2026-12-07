import assert from 'node:assert/strict';
import { mkdir, readFile, rename, rmdir } from 'node:fs/promises';
import { test } from 'node:test';
import { readServerFile } from '../dist/mcp/server-file.js';
import { serversFile } from '../dist/mcp/servers.js';
import { oauthAccount } from '../dist/mcp/oauth-store.js';
import { installMemoryKeyring } from './memory-keyring.ts';
import { oauthApi } from './mcp-oauth-kit.ts';
import { startOAuthMock } from './mcp-oauth-mock.ts';
import { startTestService } from './service-harness.ts';

test('HTTP removal preserves OAuth through a failed catalog commit and retries durable pruning', async (t) => {
  const keyring = installMemoryKeyring();
  const harness = await startTestService();
  t.after(() => harness.stop());
  const mock = await startOAuthMock();
  t.after(() => mock.close());
  const { api, put, post, stored, signIn } = oauthApi(
    () => harness,
    keyring,
    () => mock.url,
  )();
  const id = 'remove-http';
  const account = oauthAccount(harness.config.serviceId, { serverId: id, principal: '' });
  const del = () => api.send('/v1/mcp/servers/' + id, 'DELETE');
  assert.equal((await put(id)).status, 200);
  await signIn(id);
  const secret = stored(id);
  assert.ok(secret);
  const dataDir = harness.config.paths.root;
  const file = serversFile(dataDir);
  const backup = file + '.preserved';
  const original = await readFile(file);
  await rename(file, backup);
  await mkdir(file);
  try {
    const failed = await del();
    assert.equal(failed.status, 500, failed.text);
    assert.equal(stored(id), secret);
    assert.deepEqual(await readFile(backup), original);
    assert.ok((await api.status()).servers.some((s) => s.serverId === id));
  } finally {
    await rmdir(file);
    await rename(backup, file);
  }
  assert.equal((await post('/v1/mcp/connect', id)).status, 200);
  keyring.state.fail = (operation) => operation === 'delete';
  try {
    const removed = await del();
    assert.equal(removed.status, 200, removed.text);
    assert.ok(!(await api.status()).servers.some((s) => s.serverId === id));
    const committed = await readServerFile(dataDir);
    assert.ok(!committed.servers.some((s) => s.serverId === id));
    assert.ok(committed.cleanup?.accounts.includes(account));
    assert.ok(stored(id));
  } finally {
    keyring.state.fail = () => false;
  }
  assert.equal((await put('next-server')).status, 200);
  assert.equal(stored(id), undefined);
  assert.ok(!(await readServerFile(dataDir)).cleanup?.accounts.includes(account));

  await put('other-server');
  await signIn('next-server');
  await signIn('other-server');
  const deleted = await Promise.all(
    ['next-server', 'other-server'].map((name) => api.send('/v1/mcp/servers/' + name, 'DELETE')),
  );
  assert.deepEqual(
    deleted.map((reply) => reply.status),
    [200, 200],
  );
  assert.deepEqual((await api.status()).servers, []);
  assert.deepEqual((await readServerFile(dataDir)).servers, []);
  assert.equal(stored('next-server'), undefined);
  assert.equal(stored('other-server'), undefined);
});
