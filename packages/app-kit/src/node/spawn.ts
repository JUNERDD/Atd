import type { Serializable } from 'node:child_process';
import { spawnSandboxChild, type ChildLaunchSpec, type SandboxChild } from './child.js';

/** One sandboxed toolchain process (builder, `tsc`, self-check probe) run to completion. */
export interface SandboxedRunSpec extends ChildLaunchSpec {
  timeoutMs: number;
  /** An optional reply for the self-check's IPC round trip. */
  reply?: (message: unknown) => Serializable | undefined;
}

export interface SandboxedRun {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  /** The last `OUTPUT_TAIL_BYTES` of each stream. */
  stdout: string;
  stderr: string;
  messages: unknown[];
  durationMs: number;
}

const OUTPUT_TAIL_BYTES = 256 * 1024;

function tail(chunks: Buffer[]): string {
  const all = Buffer.concat(chunks);
  return all.subarray(Math.max(0, all.length - OUTPUT_TAIL_BYTES)).toString('utf8');
}

/** Runs the tool to completion, allowing IPC shutdown before a forced timeout. */
export function runSandboxed(spec: SandboxedRunSpec): Promise<SandboxedRun> {
  const started = performance.now();
  return new Promise((resolve) => {
    let child: SandboxChild | undefined;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const messages: unknown[] = [];
    let timedOut = false;
    const keep = (target: Buffer[]) => (chunk: Buffer) => {
      target.push(chunk);
      // Bound memory: drop the oldest chunks once well past the tail size.
      while (target.length > 1 && Buffer.concat(target).length > OUTPUT_TAIL_BYTES * 2)
        target.shift();
    };
    let kill: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child?.send({ t: 'shutdown' })) {
        kill = setTimeout(() => child?.kill('SIGKILL'), 1000);
      } else child?.kill('SIGKILL');
    }, spec.timeoutMs);
    const failed = (error: unknown) =>
      stderr.push(Buffer.from(`${error instanceof Error ? error.message : String(error)}\n`));
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      clearTimeout(kill);
      resolve({
        code,
        signal,
        timedOut,
        stdout: tail(stdout),
        stderr: tail(stderr),
        messages,
        durationMs: Math.round(performance.now() - started),
      });
    };
    try {
      child = spawnSandboxChild(spec);
    } catch (error) {
      failed(error);
      finish(null, null);
      return;
    }
    child.stdout?.on('data', keep(stdout));
    child.stderr?.on('data', keep(stderr));
    child.on('message', (message) => {
      messages.push(message);
      const reply = spec.reply?.(message);
      if (reply !== undefined) child?.send(reply);
    });
    child.on('error', failed);
    child.on('close', finish);
  });
}
