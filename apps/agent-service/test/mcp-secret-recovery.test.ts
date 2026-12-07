import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { KeyringBackend, keyringMcpAccount } from '../dist/credentials/keyring.js';
import {
  readServerFile,
  writeStoredServers,
  clientSecretAccount,
  KEYRING_REF,
} from '../dist/mcp/server-file.js';
import { McpServerRecords } from '../dist/mcp/server-records.js';
import { migrateMcpSecrets } from '../dist/mcp/secrets-migration.js';
import { credentialIdentity, serversFile } from '../dist/mcp/servers.js';
import { httpRecord, memoryLog } from './mcp-kit.ts';
import { installMemoryKeyring } from './memory-keyring.ts';

async function setup(t: TestContext) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'atd-mcp-secrets-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  return { dataDir, keyring: installMemoryKeyring(), serviceId: 'fixture', ...memoryLog() };
}

test('committed removal is served immediately and its credential cleanup retries after restart', async (t) => {
  const { dataDir, keyring, log, lines, serviceId } = await setup(t);
  const records = await McpServerRecords.load(dataDir, serviceId, log);
  const record = httpRecord('one', {}, { headers: { 'X-Test': 'synthetic-header' } });
  await records.putUser(record).commit();
  const base = keyringMcpAccount(credentialIdentity(serviceId, record));
  keyring.set(serviceId, base + ':oauth', 'synthetic-token');
  const listing = t.mock.method(KeyringBackend.prototype, 'listAccounts', async () => {
    throw new Error('synthetic-private-detail');
  });
  await records.removeUser(record.serverId).commit();
  assert.equal(records.find(record.serverId), undefined);
  assert.equal((await readServerFile(dataDir)).servers.length, 0);
  assert.deepEqual((await readServerFile(dataDir)).cleanup?.removed, [base]);
  assert.ok(lines.some((line) => line.includes('cleanup is pending')));
  await assert.rejects(records.putUser(record).commit(), /require cleanup/);
  listing.mock.restore();
  const restarted = await McpServerRecords.load(dataDir, serviceId, log);
  assert.equal(keyring.accounts(serviceId).get(base + ':oauth'), undefined);
  assert.equal((await readServerFile(dataDir)).cleanup, undefined);
  await restarted.putUser(record).commit();
  assert.equal(restarted.find(record.serverId)?.serverId, record.serverId);
  assert.doesNotMatch(lines.join(''), /synthetic-/);
});

for (const mixed of [false, true])
  test(
    'legacy OAuth client secret migrates with ' +
      (mixed ? 'mixed refs after partial failure' : 'no header or env secrets'),
    async (t) => {
      const { dataDir, keyring, log, lines, serviceId } = await setup(t);
      const record = httpRecord(
        'one',
        {},
        {
          auth: {
            type: 'oauth',
            scope: null,
            redirectUri: null,
            clientId: 'fixture',
            clientSecret: 'synthetic-client',
          },
        },
      );
      const headers = mixed ? { 'X-Plain': 'synthetic-header', 'X-Ref': KEYRING_REF } : {};
      const http = { ...record.http!, headers };
      await writeStoredServers(dataDir, [{ ...record, http }]);
      const account = clientSecretAccount(serviceId, record);
      const base = keyringMcpAccount(credentialIdentity(serviceId, record));
      if (mixed) {
        keyring.set(serviceId, base + ':header:X-Ref', 'synthetic-existing');
        const before = await readFile(serversFile(dataDir), 'utf8');
        keyring.state.fail = (op, name) => op === 'set' && name === account;
        await migrateMcpSecrets(dataDir, serviceId, log);
        assert.equal(await readFile(serversFile(dataDir), 'utf8'), before);
        assert.equal(keyring.accounts(serviceId).get(base + ':header:X-Plain'), 'synthetic-header');
        keyring.state.fail = () => false;
      }
      await migrateMcpSecrets(dataDir, serviceId, log);
      await migrateMcpSecrets(dataDir, serviceId, log);
      const disk = await readFile(serversFile(dataDir), 'utf8');
      assert.doesNotMatch(disk, /synthetic-/);
      assert.equal(keyring.accounts(serviceId).get(account), 'synthetic-client');
      if (mixed)
        assert.equal(keyring.accounts(serviceId).get(base + ':header:X-Ref'), 'synthetic-existing');
      assert.doesNotMatch(lines.join(''), /synthetic-/);
      const records = await McpServerRecords.load(dataDir, serviceId, log);
      assert.deepEqual(records.record(record.serverId).http?.auth, record.http?.auth);
    },
  );
