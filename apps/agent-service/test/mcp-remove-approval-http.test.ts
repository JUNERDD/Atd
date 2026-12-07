import assert from 'node:assert/strict';
import { mkdir, rename, rmdir, rm } from 'node:fs/promises';
import { test } from 'node:test';
import { McpAuthority } from '../dist/mcp/authority.js';
import { LaunchApprovals } from '../dist/mcp/launch-approvals.js';
import { launchStoreFile } from '../dist/mcp/launch-store.js';
import { readServerFile } from '../dist/mcp/server-file.js';
import { client, errorCode, exists, launcher, stdio } from './launch-helpers.ts';
import { installMemoryKeyring } from './memory-keyring.ts';
import { startTestService } from './service-harness.ts';

for (const retry of ['DELETE', 'PUT', 'restart']) {
  test('committed HTTP removal revokes the old launch approval after ' + retry, async (t) => {
    installMemoryKeyring();
    const harness = await startTestService();
    t.after(() => harness.stop());
    const api = client(harness);
    const temporary: string[] = [];
    t.after(async () => {
      for (const dir of temporary) await rm(dir, { recursive: true, force: true });
    });
    const { script, marker } = await launcher(temporary);
    const configuration = stdio(script, []);
    const put = (id: string) => api.send('/v1/mcp/servers/' + id, 'PUT', configuration);
    const del = (id: string) => api.send('/v1/mcp/servers/' + id, 'DELETE');
    const ids = ['first', 'second'];
    const fingerprints = new Map<string, string>();
    for (const id of [...ids, 'kept']) {
      assert.equal((await put(id)).status, 200);
      const fp = (await api.details(id)).details.fingerprint;
      fingerprints.set(id, fp);
      assert.equal((await api.approve(id, fp)).status, 200);
    }
    const root = harness.config.paths.root;
    const file = launchStoreFile(root);
    const backup = file + '.preserved';
    await rename(file, backup);
    await mkdir(file);
    try {
      const deleted = await Promise.all(ids.map(del));
      assert.deepEqual(
        deleted.map(({ status }) => status),
        [200, 200],
      );
      const catalog = await readServerFile(root);
      assert.deepEqual(
        catalog.servers.map(({ serverId }) => serverId),
        ['kept'],
      );
      assert.deepEqual(new Set(catalog.cleanup?.approvals), new Set(ids));
      const blocked = await put('first');
      assert.equal(blocked.status, 500, blocked.text);
      assert.equal(errorCode(blocked.json), 'internal');
      assert.equal((await api.status()).servers.length, 1);
    } finally {
      await rmdir(file);
      await rename(backup, file);
    }
    if (retry === 'restart') {
      await harness.restart();
      assert.equal((await api.status()).servers.length, 1);
      assert.equal((await readServerFile(root)).cleanup, undefined);
    }
    if (retry === 'DELETE') assert.equal((await del('first')).status, 200);
    const restored = await Promise.all(ids.map(put));
    assert.deepEqual(
      restored.map(({ status }) => status),
      [200, 200],
    );
    for (const id of ids) {
      const details = (await api.details(id)).details;
      assert.equal(details.fingerprint, fingerprints.get(id));
      assert.equal(details.state, 'required');
      assert.equal(await api.approvalOf(id), 'required');
    }
    assert.equal(await api.approvalOf('kept'), 'approved');
    assert.deepEqual(
      (await api.stored()).approvals.map(({ serverId }) => serverId),
      ['kept'],
    );
    assert.equal((await readServerFile(root)).cleanup, undefined);
    assert.equal(await exists(marker), false);
  });
}

test('an approval in progress completes before a concurrent HTTP deletion retires it', async (t) => {
  installMemoryKeyring();
  const harness = await startTestService();
  t.after(() => harness.stop());
  const api = client(harness);
  const id = 'approval-in-progress';
  const configuration = stdio('unused-fixture.mjs', []);
  const route = '/v1/mcp/servers/' + id;
  assert.equal((await api.send(route, 'PUT', configuration)).status, 200);
  const fingerprint = (await api.details(id)).details.fingerprint;
  const approving = Promise.withResolvers<void>();
  const deleting = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const read = t.mock.method(LaunchApprovals.prototype, 'details');
  read.mock.mockImplementation(async function (this: LaunchApprovals, serverId: string) {
    read.mock.restore();
    const value = await this.details(serverId);
    approving.resolve();
    await resume.promise;
    return value;
  });
  const remove = t.mock.method(McpAuthority.prototype, 'remove');
  remove.mock.mockImplementation(function (this: McpAuthority, serverId: string) {
    remove.mock.restore();
    const result = this.remove(serverId);
    deleting.resolve();
    return result;
  });
  const approval = api.approve(id, fingerprint);
  await approving.promise;
  const removal = api.send(route, 'DELETE');
  try {
    await deleting.promise;
  } finally {
    resume.resolve();
  }
  assert.equal((await approval).status, 200);
  assert.equal((await removal).status, 200);
  assert.ok(!(await api.stored()).approvals.some((item) => item.serverId === id));
  assert.equal((await api.send(route, 'PUT', configuration)).status, 200);
  assert.equal(await api.approvalOf(id), 'required');
});
