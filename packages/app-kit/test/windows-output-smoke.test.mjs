import '../../../apps/agent-service/scripts/test-local-app-data.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runtimeSpawnSpec, spawnSandboxChild } from '../dist/node/index.js';

const BYTES = 512 * 1024;
const BURSTS = 72;
const START = 'ATD-SPOOL-TEST-BURSTS\n';

test(
  'A Windows sandbox streams more than 32 MiB on each output independently',
  {
    skip: process.platform !== 'win32',
    timeout: 90_000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'atd-long-output-'));
    let child;
    let closed;
    try {
      const version = path.join(root, 'version');
      await mkdir(version);
      await writeFile(
        path.join(version, 'fixture.mjs'),
        `
      export default {
        onStart() {
          process.stdout.write(${JSON.stringify(START)});
          process.stderr.write(${JSON.stringify(START)});
        },
        api: {
          burst() {
            process.stdout.write(Buffer.alloc(${BYTES}, 17));
            process.stderr.write(Buffer.alloc(${BYTES}, 41));
            return null;
          },
        },
      };
    `,
      );
      child = spawnSandboxChild(
        runtimeSpawnSpec({
          runtimeId: 'spool-smoke',
          versionDir: version,
          dataDir: path.join(root, 'data'),
          profileDir: path.join(root, 'profiles'),
          entry: 'fixture.mjs',
          tier: 'sandboxed',
          network: 'denied',
        }),
      );
      const streams = [child.stdout, child.stderr];
      const counters = [0, 0];
      const hashes = [createHash('sha256'), createHash('sha256')];
      let notify = () => undefined;
      for (const [index, stream] of streams.entries()) {
        let prefix = '';
        let started = false;
        stream.on('data', (chunk) => {
          if (!started) {
            prefix += chunk.toString('latin1');
            const offset = prefix.indexOf(START);
            if (offset === -1) {
              prefix = prefix.slice(-(START.length - 1));
              return;
            }
            chunk = Buffer.from(prefix.slice(offset + START.length), 'latin1');
            prefix = '';
            started = true;
          }
          counters[index] += chunk.length;
          hashes[index].update(chunk);
          notify();
        });
      }
      closed = new Promise((resolve) => child.once('close', (...event) => resolve(event)));
      const exited = closed.then(([code, signal]) => {
        throw new Error(
          `The sandbox exited early (${String(signal ?? code)}), with bytes ${counters.join(', ')}.`,
        );
      });
      exited.catch(() => undefined);
      const ready = Promise.race([once(child, 'message'), exited]);
      assert.equal((await ready)[0].t, 'ready');
      for (let index = 0; index < BURSTS; index += 1) {
        const expected = (index + 1) * BYTES;
        const received = new Promise((resolve) => {
          notify = () => {
            if (counters.every((size) => size >= expected)) resolve();
          };
        });
        const reply = once(child, 'message');
        assert.equal(
          child.send({
            t: 'call',
            id: `burst-${index}`,
            target: { kind: 'api', name: 'burst' },
            input: null,
            stream: false,
          }),
          true,
        );
        const [result] = await Promise.race([reply, exited]);
        assert.equal(result.ok, true);
        await Promise.race([received, exited]);
      }
      assert.equal(child.send({ t: 'shutdown', reason: 'service' }), true);
      assert.deepEqual(await closed, [0, null]);
      assert.deepEqual(counters, [BURSTS * BYTES, BURSTS * BYTES]);
      for (const [index, byte] of [17, 41].entries()) {
        const expected = createHash('sha256');
        const burst = Buffer.alloc(BYTES, byte);
        for (let count = 0; count < BURSTS; count += 1) expected.update(burst);
        assert.equal(hashes[index].digest('hex'), expected.digest('hex'));
      }
    } finally {
      child?.kill('SIGKILL');
      await closed;
      await rm(root, { recursive: true, force: true });
    }
  },
);
