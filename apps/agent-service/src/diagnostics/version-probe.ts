import { spawn } from 'node:child_process';
import { spawnWindowsUtilityJob } from '@atd/app-kit/node';
import type { BinaryProbeOutcome } from './doctor-probes.js';
import { scrubPersonalPaths } from './scrub-paths.js';
import { versionCommand, wrongArchitecture } from './windows-version-probe.js';

export const CHILD_VERSION_TIMEOUT_MS = 1_200;

export async function runVersionProbe(
  command: string,
  args: readonly string[],
  timeoutMs = CHILD_VERSION_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<BinaryProbeOutcome> {
  const deadline = performance.now() + timeoutMs;
  const timeout = (): BinaryProbeOutcome => ({ ok: false, version: null, errorKind: 'timeout' });
  if (signal?.aborted) return timeout();
  const target = await versionCommand(command, args);
  if (signal?.aborted || performance.now() >= deadline) return timeout();
  if (!target) return { ok: false, version: null, errorKind: 'missing' };

  const failed = (error?: NodeJS.ErrnoException, stderr = ''): BinaryProbeOutcome => ({
    ok: false,
    version: null,
    errorKind:
      error?.code === 'ENOENT'
        ? 'missing'
        : wrongArchitecture(`${error?.message ?? ''} ${stderr}`, error?.code, error?.errno)
          ? 'ebadarch'
          : 'failed',
  });
  try {
    const child =
      process.platform === 'win32'
        ? spawnWindowsUtilityJob(target.file, target.args, target.cwd ?? process.cwd())
        : spawn(target.file, target.args, { cwd: target.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    return await new Promise((resolve) => {
      let timedOut = false;
      let spawnError: NodeJS.ErrnoException | undefined;
      let stdout = '';
      let stderr = '';
      const onAbort = () => {
        if (timedOut) return;
        timedOut = true;
        child.kill('SIGKILL');
        if (process.platform !== 'win32') {
          // A shell shim can leave descendants holding its pipe ends after the leader dies.
          child.stdout?.destroy();
          child.stderr?.destroy();
        }
      };
      const timer = setTimeout(onAbort, Math.max(0, deadline - performance.now()));
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        stdout += chunk.slice(0, 512 - stdout.length);
      });
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        stderr = `${stderr}${chunk}`.slice(-512);
      });
      child.once('error', (error: NodeJS.ErrnoException) => {
        spawnError = error;
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (timedOut) {
          resolve(timeout());
        } else if (spawnError || code !== 0) {
          resolve(failed(spawnError, stderr));
        } else {
          const line = scrubPersonalPaths(stdout.split(/\r?\n/, 1)[0]?.trim() ?? '').slice(0, 64);
          resolve({ ok: true, version: line || 'unknown', errorKind: null });
        }
      });
      if (signal?.aborted) onAbort();
    });
  } catch (error) {
    return failed(error instanceof Error ? error : undefined);
  }
}
