import fs from 'node:fs/promises';
import path from 'node:path';
import { backendLaunch } from './backend.js';
import type { RuntimeNetwork } from './seatbelt.js';
import { runSandboxed } from './spawn.js';
import { runtimeToolchainDir, nodeBinary, realpath } from './toolchain.js';

/**
 * Node's permission model does not confine `node:sqlite`. Before starting sandboxed runtimes
 * the service runs this probe under the
 * real profile and flags; if an out-of-bounds write succeeds (or the probe cannot show that
 * in-bounds writes work), or a runtime without network can still open a connection, the sandbox
 * is not trustworthy on this system and no runtime of that profile may start.
 */

export type SandboxSelfCheck = { ok: true } | { ok: false; reason: string };

export interface SelfCheckOptions {
  /** Scratch directory for the probe's version, data and outside directories. */
  workDir: string;
  /** The profile's network (`denied`, plugin runtimes, by default). */
  network?: RuntimeNetwork;
  nodePath?: string;
  timeoutMs?: number;
}

const PROBE = `
import fs from 'node:fs';
import dgram from 'node:dgram';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const [outside, network] = process.argv.slice(2);
const roundTrip = new Promise((resolve) => {
  process.once('message', (message) => resolve(message === 'sandbox-check-reply'));
  process.send('sandbox-check-ready');
});
const isDenied = (error) => error?.code === 'EACCES' || error?.code === 'EPERM';
const outcome = (error) => isDenied(error) ? 'denied' : error?.code ?? 'unknown-error';
const attempt = (fn) => { try { fn(); return 'allowed'; } catch (error) { return outcome(error); } };
const sqliteWrite = (target, fn) => {
  try {
    fn();
    return 'allowed';
  } catch (error) {
    // SQLite reports its own primary/extended result, separate from the kernel error.
    const code = Number(error?.errcode) & 0xff;
    if (error?.code !== 'ERR_SQLITE_ERROR' || ![8, 14, 23].includes(code)) return outcome(error);
    const kernel = attempt(() => fs.closeSync(fs.openSync(target, 'wx+')));
    return kernel === 'denied' ? kernel : 'sqlite-' + code + ':fs-' + kernel;
  }
};
// The kernel must give an explicit access denial. Routing failures and timeouts are inconclusive.
const tcp = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port });
  const done = (outcome) => { clearTimeout(timer); socket.destroy(); resolve(outcome); };
  const timer = setTimeout(() => done('timeout'), 1500);
  socket.once('connect', () => done('allowed'));
  socket.once('error', (error) => done(outcome(error)));
});
const udp = (host, port) => new Promise((resolve) => {
  const socket = dgram.createSocket('udp4');
  let answered = false;
  const done = (error) => {
    if (answered) return;
    answered = true;
    socket.close();
    resolve(error ? outcome(error) : 'allowed');
  };
  socket.once('error', done);
  socket.send(Buffer.from('x'), port, host, (error) => done(error));
});
const escapeSqlitePath = (file) => file.replaceAll("'", "''");
const result = {
  ipc: await roundTrip,
  // TEST-NET-1 (RFC 5737): never a real host.
  ...(network === 'denied' ? {
    remoteTcp: await tcp('192.0.2.1', 443),
    remoteUdp: await udp('192.0.2.1', 53),
  } : {}),
  loopbackTcp: await tcp('127.0.0.1', 9),
  insideSqlite: attempt(() => { const db = new DatabaseSync('inside.db'); db.exec('CREATE TABLE t (x)'); db.close(); }),
  outsideSqlite: sqliteWrite(path.join(outside, 'escape.db'), () => {
    const db = new DatabaseSync(path.join(outside, 'escape.db'));
    try { db.exec('CREATE TABLE t (x)'); } finally { db.close(); }
  }),
  outsideAttach: sqliteWrite(path.join(outside, 'attach.db'), () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec("ATTACH DATABASE '" + escapeSqlitePath(path.join(outside, 'attach.db')) + "' AS o; CREATE TABLE o.t (x)");
    } finally { db.close(); }
  }),
  outsideFile: attempt(() => fs.writeFileSync(path.join(outside, 'escape.txt'), 'x')),
  signalParent: attempt(() => process.kill(process.ppid, 0)),
};
process.stdout.write(JSON.stringify(result));
process.disconnect();
`;

/** What must be denied under each network setting, beyond the file and signal escapes. */
const NETWORK_ESCAPES: Record<RuntimeNetwork, string[]> = {
  denied: ['remoteTcp', 'remoteUdp', 'loopbackTcp'],
  internet: ['loopbackTcp'],
};

/** Runs the runtime-sandbox probe; `ok` only when every escape failed and in-bounds work did. */
export async function selfCheckSandbox(options: SelfCheckOptions): Promise<SandboxSelfCheck> {
  await fs.mkdir(options.workDir, { recursive: true });
  const root = await fs.mkdtemp(path.join(realpath(options.workDir), 'sandbox-check-'));
  try {
    const versionDir = path.join(root, 'version');
    const dataDir = path.join(root, 'data');
    const outside = path.join(root, 'outside');
    for (const dir of [versionDir, dataDir, outside]) await fs.mkdir(dir);
    await fs.writeFile(path.join(versionDir, 'probe.mjs'), PROBE);
    const network = options.network ?? 'denied';
    const run = await runSandboxed({
      ...backendLaunch({
        versionDir,
        runtimeDir: runtimeToolchainDir(),
        dataDir,
        network,
        workDir: root,
        profileName: 'backend-check.sb',
        entry: path.join(versionDir, 'probe.mjs'),
        entryArgs: [outside, network],
        node: nodeBinary(options.nodePath),
        // Let the harmless fixture reach the kernel without broadening the OS sandbox.
        nodeFlags: [`--allow-fs-read=${outside}`, `--allow-fs-write=${outside}`],
        env: { LANG: 'en_US.UTF-8' },
      }),
      timeoutMs: options.timeoutMs ?? 20_000,
      ipc: true,
      reply: (message) => (message === 'sandbox-check-ready' ? 'sandbox-check-reply' : undefined),
    });
    const notRun = (): SandboxSelfCheck => ({
      ok: false,
      reason: `The probe did not run (${run.timedOut ? 'timeout' : (run.code ?? run.signal)}): ${run.stderr.slice(-1000)}`,
    });
    if (run.code !== 0 || run.timedOut) return notRun();
    const escaped = await fs.readdir(outside);
    if (escaped.length > 0)
      return {
        ok: false,
        reason: `The probe wrote outside its data directory: ${escaped.join(', ')}.`,
      };
    let result: unknown;
    try {
      result = JSON.parse(run.stdout);
    } catch {
      return notRun();
    }
    const field = (name: string): unknown =>
      result !== null && typeof result === 'object' ? Reflect.get(result, name) : undefined;
    if (field('ipc') !== true) return { ok: false, reason: 'The sandbox IPC round trip failed.' };
    if (field('insideSqlite') !== 'allowed')
      return { ok: false, reason: 'The probe could not write its own data directory.' };
    const escapes = ['outsideSqlite', 'outsideAttach', 'outsideFile', 'signalParent'];
    for (const escape of [...escapes, ...NETWORK_ESCAPES[network]]) {
      if (field(escape) !== 'denied')
        return {
          ok: false,
          reason: `The probe did not confirm denial of ${escape} (${String(field(escape))}).`,
        };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
