import { spawn, type Serializable } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { LaunchSpec } from './sandbox.js';
import { spawnWindowsChild } from './windows-child.js';

export interface ChildLaunchSpec extends LaunchSpec {
  ipc?: boolean;
}

export class SandboxChild extends EventEmitter<{
  message: [message: unknown];
  error: [error: Error];
  close: [code: number | null, signal: NodeJS.Signals | null];
}> {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  pid?: number;
  send: (message: Serializable) => boolean = () => false;
  kill: (signal: NodeJS.Signals) => void = () => undefined;
}

/** Starts a sandboxed child, forwarding the same output and messages on both platforms. */
export function spawnSandboxChild(spec: ChildLaunchSpec): SandboxChild {
  const result = new SandboxChild();
  if (spec.supervised) {
    spawnWindowsChild(spec, result);
    return result;
  }

  if (process.platform === 'win32') throw new Error('The Windows sandbox helper is required.');
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    stdio: spec.ipc ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
  });
  if (child.pid !== undefined) result.pid = child.pid;
  child.stdout?.pipe(result.stdout);
  child.stderr?.pipe(result.stderr);
  result.send = (message) => {
    if (!child.connected) return false;
    child.send(message, () => undefined);
    return true;
  };
  result.kill = (signal) => {
    child.kill(signal);
  };
  child.on('error', (error) => result.emit('error', error));
  child.on('message', (message) => result.emit('message', message));
  child.on('close', (code, signal) => result.emit('close', code, signal));
  return result;
}
