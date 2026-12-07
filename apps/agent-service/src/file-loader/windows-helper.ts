import { spawn } from 'node:child_process';
import { open, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withTempFile, type ProcessOptions, type RunProcess } from './process.js';

/** Pass regular file handles so Node creates no default-security IPC pipes for this helper. */
export const runWindowsFileHelper: RunProcess = async (exe, args, options) => {
  options.signal?.throwIfAborted();
  return withTempFile(new Uint8Array(), 'stdout', async (file, dir) => {
    const stdout = await open(file, 'r+');
    try {
      const errorFile = path.join(dir, 'stderr');
      const stderr = await open(errorFile, 'wx+', 0o600);
      try {
        const code = await new Promise<number | null>((resolve, reject) => {
          const child = spawn(exe, args, {
            stdio: ['ignore', stdout.fd, stderr.fd],
            windowsHide: true,
            timeout: options.timeoutMs,
            killSignal: 'SIGKILL',
            ...(options.signal && { signal: options.signal }),
          });
          let failure: Error | undefined;
          child.once('error', (error) => {
            failure = error;
          });
          child.once('close', (exit) => {
            if (failure) reject(failure);
            else resolve(exit);
          });
        });
        options.signal?.throwIfAborted();
        if (
          (await stderr.stat()).size > options.maxBuffer ||
          (await stdout.stat()).size > options.maxBuffer
        )
          throw new Error('The converted output is too large.');
        const detail = await readFile(errorFile);
        if (code !== 0)
          throw new Error(
            detail.toString().trim() || 'Windows file conversion failed or timed out.',
          );
        return { stdout: await readFile(file), stderr: detail };
      } finally {
        await stderr.close();
      }
    } finally {
      await stdout.close();
    }
  });
};

export async function nativeFileTool(args: string[], run: RunProcess, options: ProcessOptions) {
  const { resolveWindowsSandboxHelper } = await import('@atd/app-kit/node');
  return run(resolveWindowsSandboxHelper(), args, options);
}

export function windowsJpeg(
  bytes: Uint8Array,
  extension: string,
  run: RunProcess,
  signal?: AbortSignal,
) {
  return withTempFile(bytes, extension, async (file, dir) => {
    const output = path.join(dir, 'image.jpg');
    await writeFile(output, '', { flag: 'wx', mode: 0o600 });
    await nativeFileTool(['image-jpeg', file, output], run, {
      timeoutMs: 30_000,
      maxBuffer: 1024 * 1024,
      ...(signal && { signal }),
    });
    return new Uint8Array(await readFile(output));
  });
}
