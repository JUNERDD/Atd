import assert from 'node:assert/strict';
import { createDecipheriv, hkdfSync } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { WindowsCredentialVault } from '../dist/credentials/win-vault.js';

const namespace = 'ai-agent-service:fixture';
const provider = 'provider:fixture';
const longAccount = `mcp:fixture:header:${'汉'.repeat(600)}`;
const oauth = 'oauth-fixture/'.repeat(1_024);

function fixtureStorage() {
  const writers = new Map<string, Promise<void>>();
  async function lock(file: string) {
    const previous = writers.get(file);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    writers.set(file, pending);
    await previous;
    return async () => {
      if (writers.get(file) === pending) writers.delete(file);
      release();
    };
  }
  return {
    async withDirectory<T>(
      dir: string,
      operation: (signal: AbortSignal) => Promise<T>,
      signal = new AbortController().signal,
    ) {
      await mkdir(dir, { recursive: true });
      return operation(signal);
    },
    lock,
    async protect() {},
    async check() {},
    async initializeKey<T>(service: string, operation: () => Promise<T>) {
      const release = await lock(service);
      try {
        return await operation();
      } finally {
        await release();
      }
    },
  };
}

async function tempRoot(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'atd-vault-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function fixtureKeys() {
  let stored: string | undefined;
  let writes = 0;
  let failure: Error | undefined;
  return {
    get writes() {
      return writes;
    },
    async get() {
      if (failure) throw failure;
      return stored;
    },
    failReads(error: Error | undefined) {
      failure = error;
    },
    async set(secret: string) {
      writes += 1;
      stored = secret;
    },
    erase() {
      stored = undefined;
    },
  };
}

test('Windows vault retains large OAuth and long UTF-8 account names across concurrent writers', async (t) => {
  const root = await tempRoot(t);
  const keys = fixtureKeys();
  const storage = fixtureStorage();
  const first = new WindowsCredentialVault(root, namespace, keys, storage);
  const second = new WindowsCredentialVault(root, namespace, keys, storage);
  assert.equal(await first.probe(), false);
  assert.equal(await first.delete(provider), false);
  await Promise.all([
    first.set(provider, oauth),
    second.set(longAccount, 'mcp-fixture'.repeat(600)),
  ]);
  assert.equal(keys.writes, 1);
  assert.equal(await second.get(provider), oauth);
  assert.equal(await first.get(longAccount), 'mcp-fixture'.repeat(600));
  assert.deepEqual((await second.list()).sort(), [longAccount, provider]);
  assert.equal(await first.probe(), true);
  const onDisk = await readFile(path.join(root, 'credentials', 'vault.v1.json'), 'utf8');
  assert.equal(onDisk.includes('oauth-fixture'), false);
  assert.equal(onDisk.includes('mcp-fixture'), false);
  const storedMaster = (await keys.get())!;
  assert.equal(onDisk.includes(storedMaster), false);
  const { entries } = JSON.parse(onDisk) as {
    entries: Record<string, { iv: string; tag: string; data: string }>;
  };
  const sample = entries[provider]!;
  const context = Buffer.from(`${namespace}\0${provider}`);
  const master = Buffer.from(storedMaster, 'base64');
  const expectedKey = Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), context, 32));
  const decrypt = createDecipheriv('aes-256-gcm', expectedKey, Buffer.from(sample.iv, 'base64'));
  decrypt.setAAD(context);
  decrypt.setAuthTag(Buffer.from(sample.tag, 'base64'));
  assert.equal(
    Buffer.concat([decrypt.update(Buffer.from(sample.data, 'base64')), decrypt.final()]).toString(
      'utf8',
    ),
    oauth,
  );
  assert.equal(await second.delete(provider), true);
  assert.equal(await first.get(provider), undefined);
  assert.equal(await second.get(longAccount), 'mcp-fixture'.repeat(600));
});

test('Windows vault shares only the fixed master when a profile identity is copied to another directory', async (t) => {
  const keys = fixtureKeys();
  const storage = fixtureStorage();
  const first = new WindowsCredentialVault(await tempRoot(t), namespace, keys, storage);
  const second = new WindowsCredentialVault(await tempRoot(t), namespace, keys, storage);
  await Promise.all([first.set(provider, 'first'), second.set(provider, 'second')]);
  assert.equal(keys.writes, 1);
  assert.equal(await first.get(provider), 'first');
  assert.equal(await second.get(provider), 'second');
});

test('Windows vault fails closed if ciphertext is copied to another account or the master is lost', async (t) => {
  const root = await tempRoot(t);
  const keys = fixtureKeys();
  const vault = new WindowsCredentialVault(root, namespace, keys, fixtureStorage());
  await vault.set(provider, oauth);
  const file = path.join(root, 'credentials', 'vault.v1.json');
  const original = await readFile(file, 'utf8');
  const swapped = JSON.parse(original) as { entries: Record<string, unknown> };
  swapped.entries[longAccount] = swapped.entries[provider];
  await writeFile(file, JSON.stringify(swapped));
  await assert.rejects(vault.get(longAccount), /authentication failed/);
  await assert.rejects(vault.list(), /authentication failed/);
  await writeFile(file, original);

  keys.erase();
  await assert.rejects(vault.get(provider), /master key is missing/);
  await assert.rejects(vault.delete(provider), /master key is missing/);
  await assert.rejects(vault.set(provider, 'replacement'), /master key is missing/);
  await assert.rejects(vault.probe(), /master key is missing/);
  assert.equal(keys.writes, 1);
  assert.equal(await readFile(file, 'utf8'), original);
});

test('Windows vault recovery preserves original ciphertext and allows signing in again', async (t) => {
  const root = await tempRoot(t);
  const keys = fixtureKeys();
  const storage = fixtureStorage();
  const first = new WindowsCredentialVault(root, namespace, keys, storage);
  const second = new WindowsCredentialVault(root, namespace, keys, storage);
  const dir = path.join(root, 'credentials');
  const file = path.join(dir, 'vault.v1.json');
  await first.set(provider, oauth);
  const saved = await readFile(file);

  await assert.rejects(first.recoverLostMaster(), /master key is present/);
  keys.erase();
  const results = await Promise.allSettled([first.recoverLostMaster(), second.recoverLostMaster()]);
  const done = results.filter((result) => result.status === 'fulfilled');
  const failed = results.filter((result) => result.status === 'rejected');
  assert.equal(done.length, 1);
  assert.equal(failed.length, 1);
  assert.match(String(failed[0]?.reason), /no Windows credential vault/);
  const backup = done[0]!.value;
  assert.equal(path.dirname(backup), dir);
  assert.match(path.basename(backup), /^vault\.v1\.lost-master-[0-9a-f-]+\.json$/);
  assert.deepEqual(await readFile(backup), saved);
  assert.deepEqual(await readdir(dir), [path.basename(backup)]);
  assert.equal(await keys.get(), undefined);
  assert.deepEqual(await first.list(), []);

  await first.set(provider, 'signed-in-again');
  assert.equal(await second.get(provider), 'signed-in-again');
  assert.equal(keys.writes, 2);
  assert.deepEqual(await readFile(backup), saved);
});

test('Windows vault recovery preserves the current vault on inaccessible, wrong, or malformed keys and ciphertext', async (t) => {
  const root = await tempRoot(t);
  const keys = fixtureKeys();
  const vault = new WindowsCredentialVault(root, namespace, keys, fixtureStorage());
  const dir = path.join(root, 'credentials');
  const file = path.join(dir, 'vault.v1.json');
  await vault.set(provider, oauth);
  const saved = await readFile(file, 'utf8');

  keys.failReads(new Error('Credential Manager temporarily unavailable'));
  await assert.rejects(vault.recoverLostMaster(), /temporarily unavailable/);
  keys.failReads(undefined);
  await keys.set(Buffer.alloc(32, 7).toString('base64'));
  await assert.rejects(vault.recoverLostMaster(), /master key is present/);
  await assert.rejects(vault.probe(), /authentication failed/);
  await keys.set('not a 32-byte key');
  await assert.rejects(vault.recoverLostMaster(), /master key is malformed/);
  assert.equal(await readFile(file, 'utf8'), saved);

  keys.erase();
  const malformed = JSON.parse(saved) as { check: { tag: string } };
  malformed.check.tag = 'YQ==';
  await writeFile(file, JSON.stringify(malformed));
  await assert.rejects(vault.recoverLostMaster(), /invalid format/);
  assert.equal(await readFile(file, 'utf8'), JSON.stringify(malformed));
  assert.deepEqual(await readdir(dir), ['vault.v1.json']);
});

test('Windows vault read racing a concurrent write never poisons the cache with stale state', async (t) => {
  const root = await tempRoot(t);
  const storage = fixtureStorage();
  const baseKeys = fixtureKeys();
  const writer = new WindowsCredentialVault(root, namespace, baseKeys, storage);
  await writer.set(provider, 'v1');

  let pauseNextGet = false;
  let enteredKeyGet!: () => void;
  let resumeKeyGet!: () => void;
  const keyGetEntered = new Promise<void>((resolve) => {
    enteredKeyGet = resolve;
  });
  const keyGetGate = new Promise<void>((resolve) => {
    resumeKeyGet = resolve;
  });
  const gatedKeys = {
    async get() {
      if (pauseNextGet) {
        pauseNextGet = false;
        enteredKeyGet();
        await keyGetGate;
      }
      return baseKeys.get();
    },
    async set(secret: string) {
      return baseKeys.set(secret);
    },
  };

  // Case 1: In-process concurrent get() + set() on the same vault instance.
  const sameInstance = new WindowsCredentialVault(root, namespace, gatedKeys, storage);
  pauseNextGet = true;
  const inflightSame = sameInstance.get(provider);
  await keyGetEntered;
  await sameInstance.set(provider, 'v2');
  resumeKeyGet();
  assert.equal(await inflightSame, 'v1');
  assert.equal(await sameInstance.get(provider), 'v2');

  // Case 2: Cross-instance concurrent get() + writer.set() while reader awaits masterKey().
  let enteredCross!: () => void;
  let resumeCross!: () => void;
  const crossEntered = new Promise<void>((resolve) => {
    enteredCross = resolve;
  });
  const crossGate = new Promise<void>((resolve) => {
    resumeCross = resolve;
  });
  let pauseCross = true;
  const crossReader = new WindowsCredentialVault(
    root,
    namespace,
    {
      async get() {
        if (pauseCross) {
          pauseCross = false;
          enteredCross();
          await crossGate;
        }
        return baseKeys.get();
      },
      set: (secret) => baseKeys.set(secret),
    },
    storage,
  );
  const inflightCross = crossReader.get(provider);
  await crossEntered;
  await writer.set(provider, 'v3');
  resumeCross();
  assert.equal(await inflightCross, 'v2');
  assert.equal(await crossReader.get(provider), 'v3');
});
