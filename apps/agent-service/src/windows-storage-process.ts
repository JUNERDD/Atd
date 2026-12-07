import { randomUUID } from 'node:crypto';
import { rm, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  openWindowsPrivateTempFile,
  runWindowsHostHelper,
  startWindowsHostCommand,
} from './platform/windows-host-tool.js';

const PIN_POLL_BACKOFF_MS = [2, 5, 15] as const;

export async function storageCommand(command: string, args: string[]): Promise<void> {
  const { done } = startWindowsHostCommand(command, args);
  const error = await done;
  if (error) throw error;
}

async function readReply(file: FileHandle): Promise<string> {
  const buffer = Buffer.alloc(4096);
  const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
  return buffer.toString('utf8', 0, bytesRead);
}

export async function captureStorageCommand(command: string, args: string[]): Promise<string> {
  const { stdout } = await runWindowsHostHelper([command, ...args], {
    timeoutMs: 30_000,
    maxBuffer: 64 * 1024,
    formatError: (detail, code, signal) =>
      `Windows ${command} failed (exit ${code ?? signal}). ${detail}`.trim(),
  });
  return stdout.toString('utf8').trim();
}

export async function runWithDirectoryPin<T>(
  target: string,
  operation: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const eventName = `Local\\Atd.StoragePin.${process.pid}.${randomUUID()}`;
  const output = await openWindowsPrivateTempFile('pin');
  try {
    const { child, done } = startWindowsHostCommand(
      'storage-pin-dir',
      [path.toNamespacedPath(target), String(process.pid), eventName],
      output.handle.fd,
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
      let attempt = 0;
      for (;;) {
        const result = await readReply(output.handle);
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
        const waitMs = PIN_POLL_BACKOFF_MS[Math.min(attempt, PIN_POLL_BACKOFF_MS.length - 1)]!;
        attempt += 1;
        // Observe process closure promptly while keeping diagnostic output available on failure.
        await delay(waitMs, undefined, { signal: activeSignal }).catch(() => undefined);
        signal?.throwIfAborted();
      }
      return await operation(activeSignal);
    } finally {
      if (!disconnected) {
        try {
          await storageCommand('storage-unpin', [eventName]);
        } catch {
          child.kill();
        }
      }
      await done;
    }
  } finally {
    await output.handle.close();
    await rm(output.path, { force: true }).catch(() => undefined);
  }
}
