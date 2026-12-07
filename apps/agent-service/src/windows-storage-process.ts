import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { open, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

async function startStorageCommand(command: string, args: string[], output?: number) {
  const { resolveWindowsSandboxHelper } = await import('@atd/app-kit/node');
  const helper = resolveWindowsSandboxHelper();
  // The capture descriptor is an already-open regular file. Node creates no stdio pipes.
  const child = spawn(helper, [command, ...args], {
    stdio: ['ignore', output ?? 'ignore', output ?? 'ignore'],
    windowsHide: true,
  });
  const done = (once(child, 'close') as Promise<[number | null, string | null]>).then(
    ([code, signal]) =>
      code === 0 ? undefined : new Error(`Windows ${command} failed (exit ${code ?? signal}).`),
    (error: unknown) => new Error(`Windows ${command} could not start.`, { cause: error }),
  );
  return { child, done };
}

export async function storageCommand(command: string, args: string[]): Promise<void> {
  const { done } = await startStorageCommand(command, args);
  const error = await done;
  if (error) throw error;
}

async function outputDirectory(): Promise<string> {
  const dir = path.join(tmpdir(), `atd-storage-${randomUUID()}`);
  await storageCommand('storage-prepare-directory', [path.toNamespacedPath(dir)]);
  return dir;
}

async function readReply(file: FileHandle): Promise<string> {
  const buffer = Buffer.alloc(4096);
  const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
  return buffer.toString('utf8', 0, bytesRead);
}

export async function captureStorageCommand(command: string, args: string[]): Promise<string> {
  const dir = await outputDirectory();
  try {
    const output = await open(path.join(dir, 'result'), 'wx+');
    try {
      const { done } = await startStorageCommand(command, args, output.fd);
      const error = await done;
      const result = (await readReply(output)).trim();
      if (error) throw new Error(`${error.message} ${result}`.trim(), { cause: error });
      return result;
    } finally {
      await output.close();
    }
  } finally {
    await rm(dir, { force: true, recursive: true }).catch(() => undefined);
  }
}

export async function runWithDirectoryPin<T>(
  target: string,
  operation: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const dir = await outputDirectory();
  const stop = path.join(dir, 'stop');
  try {
    const output = await open(path.join(dir, 'result'), 'wx+');
    try {
      const { child, done } = await startStorageCommand(
        'storage-pin-dir',
        [path.toNamespacedPath(target), String(process.pid), path.toNamespacedPath(stop)],
        output.fd,
      );
      let disconnected = false;
      const pin = new AbortController();
      void done.then((error) => {
        disconnected = true;
        pin.abort(error ?? new Error('The Windows credential directory pin stopped.'));
      });
      const activeSignal = signal ? AbortSignal.any([signal, pin.signal]) : pin.signal;
      try {
        const deadline = performance.now() + 15_000;
        for (;;) {
          const result = await readReply(output);
          if (result.trim() === 'busy')
            throw new Error(
              'Windows credential directory is busy. Close programs moving it and retry.',
            );
          if (disconnected && !signal?.aborted) {
            throw new Error(
              `Could not secure the Windows credential directory. ${result.trim()}`.trim(),
              { cause: pin.signal.reason },
            );
          }
          activeSignal.throwIfAborted();
          if (/^locked\r?\n$/.test(result)) break;
          if (performance.now() >= deadline)
            throw new Error('Timed out securing the Windows credential directory.');
          // Observe process closure in the loop so its diagnostic output is available on failure.
          await delay(20, undefined, signal ? { signal } : undefined);
        }
        return await operation(activeSignal);
      } finally {
        if (!disconnected) {
          try {
            await writeFile(stop, '', { flag: 'wx' });
          } catch {
            child.kill();
          }
        }
        await done;
      }
    } finally {
      await output.close();
    }
  } finally {
    await rm(dir, { force: true, recursive: true }).catch(() => undefined);
  }
}
