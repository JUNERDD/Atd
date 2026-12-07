import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ChildLaunchSpec, SandboxChild } from './child.js';
import { openWindowsPipe, windowsPipeQueue, type WindowsPipe } from './windows-pipe.js';
import { windowsSpool } from './windows-spool.js';

const PIPE_READY = 'ATD_SANDBOX_PIPE_READY=';
const CHILD_PID = /^ATD_SANDBOX_CHILD_PID=(\d{1,10})$/;
const READ_INTERVAL_MS = 25;
const OUTPUT_BYTES = 32 * 1024 * 1024;
const READ_BYTES = 64 * 1024;
const CONTROL_BYTES = 256;
const GUARDIAN_GRACE_MS = 10_000;

async function guardianFinished(dir: string): Promise<boolean> {
  if (!fs.existsSync(path.join(dir, 'guardian.started'))) return true;
  const done = path.join(dir, 'guardian.done');
  const until = performance.now() + GUARDIAN_GRACE_MS;
  while (!fs.existsSync(done)) {
    if (performance.now() >= until) return false;
    await sleep(READ_INTERVAL_MS);
  }
  return true;
}

/**
 * The initial helper spawn inherits only file handles. The authenticated pipe is created by the
 * native helper. Its readiness and target PID are written before any target code is resumed.
 */
export function spawnWindowsChild(spec: ChildLaunchSpec, result: SandboxChild): void {
  if (spec.profilePath === undefined) throw new Error('Missing Windows sandbox policy.');
  const directory = path.dirname(spec.profilePath);
  const spool = windowsSpool(spec, directory);
  let stdout: ReturnType<typeof spool.create> | undefined;
  let stderr: ReturnType<typeof spool.create> | undefined;
  const key = spec.ipc ? randomBytes(32) : undefined;
  try {
    if (key) {
      fs.writeFileSync(path.join(directory, 'ipc.key'), key.toString('hex'), {
        flag: 'wx',
        mode: 0o600,
      });
    }
    stdout = spool.create('stdout');
    stderr = spool.create('stderr');
    const child = spawn(spec.command, spec.ipc ? [...spec.args, '--ipc'] : spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      windowsHide: true,
      stdio: ['ignore', stdout.fd, stderr.fd],
    });

    let pipe: WindowsPipe | undefined;
    let stopping = false;
    let failed = false;
    const controlPath = path.join(directory, 'control');
    const queue = key ? windowsPipeQueue() : undefined;
    const kill = (signal: NodeJS.Signals) => {
      if (stopping) return;
      stopping = true;
      child.kill(signal);
    };
    const fail = (error: Error) => {
      failed = true;
      result.emit('error', error);
      kill('SIGKILL');
    };
    result.send = (message) => !stopping && (queue?.send(message) ?? false);
    result.kill = kill;

    const readControl = () => {
      if (result.pid !== undefined) return;
      const control = fs.statSync(controlPath, { throwIfNoEntry: false });
      if (!control) return;
      if (control.size > CONTROL_BYTES)
        throw new Error('Invalid Windows sandbox control metadata.');
      const text = fs.readFileSync(controlPath, 'utf8');
      const lines = text
        .slice(0, text.lastIndexOf('\n') + 1)
        .trimEnd()
        .split('\n');
      if (text.length === 0 || lines[0] === '') return;
      if (key && queue && pipe === undefined) {
        const name = lines[0];
        if (!name?.startsWith(PIPE_READY))
          throw new Error('Missing Windows sandbox IPC control metadata.');
        pipe = openWindowsPipe(
          name.slice(PIPE_READY.length),
          key,
          queue,
          (message) => {
            // The helper writes the actual target PID before resuming its code.
            readControl();
            if (result.pid === undefined)
              throw new Error('Missing Windows sandbox target process ID.');
            result.emit('message', message);
          },
          fail,
        );
      }
      const pidLine = lines[spec.ipc ? 1 : 0];
      if (pidLine === undefined) return;
      const pid = Number(CHILD_PID.exec(pidLine)?.[1]);
      if (!Number.isInteger(pid) || pid < 1 || pid > 0xffffffff)
        throw new Error('Invalid Windows sandbox target process ID.');
      result.pid = pid;
    };

    function drain(budget: number, final = false) {
      const available = (stream: typeof result.stdout) =>
        final || !stream.writableNeedDrain ? budget : 0;
      const readers = [
        readControl,
        () => stdout?.read((data) => result.stdout.write(data), available(result.stdout), final),
        () => stderr?.read((data) => result.stderr.write(data), available(result.stderr), final),
      ];
      const errors: string[] = [];
      for (const read of readers) {
        try {
          read();
        } catch (error) {
          errors.push(error instanceof Error ? error.message : String(error));
        }
      }
      if (errors.length) throw new Error(errors.join(' '));
    }
    const timer = setInterval(() => {
      try {
        if (!stopping) drain(READ_BYTES * 4);
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    }, READ_INTERVAL_MS);

    child.on('error', fail);
    const closed = async (code: number | null, signal: NodeJS.Signals | null) => {
      clearInterval(timer);
      const reaped = await guardianFinished(directory);
      if (!reaped) {
        failed = true;
        result.emit(
          'error',
          new Error('The Windows sandbox guardian did not confirm cleanup in time.'),
        );
      }
      try {
        drain(OUTPUT_BYTES, true);
      } catch (error) {
        failed = true;
        result.emit('error', error instanceof Error ? error : new Error(String(error)));
      }
      const report = (error: unknown) => {
        failed = true;
        result.emit('error', error instanceof Error ? error : new Error(String(error)));
      };
      const finish = async () => {
        for (const reader of [stdout, stderr]) {
          try {
            reader?.close();
          } catch (error) {
            report(error);
          }
        }
        result.stdout.end();
        result.stderr.end();
        // Even on a timeout, publish that Node no longer needs this capsule. The native
        // guardian still pins it until its worker and filesystem grants have been reaped.
        const release = spec.cleanup?.();
        if (reaped) await release?.catch(report);
        else void release?.catch((error: unknown) => console.warn(error));
        result.emit('close', failed ? null : code, signal);
      };
      const finishClose = () => void finish();
      if (pipe) pipe.drainAndClose(finishClose);
      else finishClose();
    };
    child.on('close', (code, signal) => {
      void closed(code, signal);
    });
  } catch (error) {
    stdout?.close();
    stderr?.close();
    void spec.cleanup?.().catch((cleanupError: unknown) => console.warn(cleanupError));
    throw error;
  } finally {
    if (stdout) fs.closeSync(stdout.fd);
    if (stderr) fs.closeSync(stderr.fd);
  }
}
