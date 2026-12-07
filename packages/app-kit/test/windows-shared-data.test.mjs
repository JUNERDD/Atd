import assert from 'node:assert/strict';
import { on } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runtimeSpawnSpec, spawnSandboxChild } from '../dist/node/index.js';

async function start(t, root, revision, cleanup) {
  const versionDir = path.join(root, 'revisions', revision);
  await mkdir(versionDir, { recursive: true });
  await writeFile(
    path.join(versionDir, 'index.mjs'),
    `
      import fs from 'node:fs';
      let db;
      let kv;
      export default {
        onStart(ctx) {
          db = ctx.db;
          kv = ctx.kv;
          db.exec('CREATE TABLE IF NOT EXISTS writes (name TEXT PRIMARY KEY, text TEXT NOT NULL)');
          db.prepare('INSERT OR IGNORE INTO writes VALUES (?, ?)').run('existing', 'initial');
          if (kv.get('existing') === undefined) kv.set('existing', 'initial');
        },
        api: {
          append({ name, text }) {
            const previous = fs.existsSync(name) ? fs.readFileSync(name, 'utf8') : '';
            const fromDb = db.prepare('SELECT text FROM writes WHERE name = ?').get(name)?.text ?? '';
            const fromKv = kv.get(name) ?? '';
            const temporary = name + '.tmp-' + process.pid;
            fs.writeFileSync(temporary, previous + text);
            fs.renameSync(temporary, name);
            db.prepare('INSERT OR REPLACE INTO writes VALUES (?, ?)').run(name, fromDb + text);
            kv.set(name, fromKv + text);
            return {
              pid: process.pid,
              text: fs.readFileSync(name, 'utf8'),
              db: db.prepare('SELECT text FROM writes WHERE name = ?').get(name).text,
              kv: kv.get(name),
            };
          },
        },
      };
    `,
  );
  const spec = runtimeSpawnSpec({
    runtimeId: 'shared-data-smoke',
    versionDir,
    entry: 'index.mjs',
    dataDir: path.join(root, 'data'),
    profileDir: path.join(root, 'profiles'),
    tier: 'sandboxed',
    network: 'denied',
  });
  const child = spawnSandboxChild(spec);
  let stderr = '';
  child.stdout.resume();
  child.stderr.setEncoding('utf8').on('data', (text) => (stderr += text));
  const closed = new Promise((resolve) =>
    child.once('close', (code, signal) => resolve([code, signal])),
  );
  const messages = on(child, 'message', { signal: t.signal, close: ['close'] });
  cleanup.push(async () => {
    child.kill('SIGKILL');
    await closed;
    await messages.return();
  });
  async function receive(type) {
    try {
      for (;;) {
        const next = await messages.next();
        assert.ok(!next.done, `Worker ${revision} closed before ${type}. ${stderr}`);
        const [message] = next.value;
        if (message.t === type) return message;
      }
    } catch (error) {
      throw new Error(`Worker ${revision} did not report ${type}. ${stderr}`, { cause: error });
    }
  }
  assert.deepEqual((await receive('ready')).registry.api, ['append']);
  assert.ok(child.pid > 0);
  return {
    pid: child.pid,
    async append(name, text, expected) {
      assert.ok(
        child.send({
          t: 'call',
          id: name,
          target: { kind: 'api', name: 'append' },
          input: { name, text },
          stream: false,
        }),
      );
      const result = await receive('result');
      assert.deepEqual(result, {
        t: 'result',
        id: name,
        ok: true,
        value: { pid: child.pid, text: expected, db: expected, kv: expected },
      });
    },
    async stop() {
      assert.ok(child.send({ t: 'shutdown', reason: 'service' }));
      assert.deepEqual(await closed, [0, null], stderr);
    },
  };
}

test(
  'Sandboxed revisions remain ready together on one plugin data directory',
  {
    skip: !['darwin', 'win32'].includes(process.platform),
    timeout: 180_000,
  },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'Atd Shared Plugin Data-'));
    const previous = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = root;
    const cleanup = [];
    try {
      await mkdir(path.join(root, 'data'));
      await writeFile(path.join(root, 'data', 'existing'), 'initial');
      const first = await start(t, root, 'v1', cleanup);
      for (const name of ['app.db', 'kv.db']) {
        const header = (await readFile(path.join(root, 'data', name))).subarray(0, 16);
        assert.deepEqual(header, Buffer.from('SQLite format 3\0'));
      }
      await first.append('before', 'v1', 'v1');
      const second = await start(t, root, 'v2', cleanup);
      assert.notEqual(first.pid, second.pid);
      await second.append('before', '-v2', 'v1-v2');
      await second.append('during', 'v2', 'v2');
      await first.append('during', '-v1', 'v2-v1');
      await first.stop();
      await second.append('existing', '-survivor', 'initial-survivor');
      await second.append('during', '-after', 'v2-v1-after');
      await second.stop();
      assert.equal(await readFile(path.join(root, 'data', 'during'), 'utf8'), 'v2-v1-after');
    } finally {
      await Promise.all(cleanup.map((reap) => reap()));
      if (previous === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = previous;
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
