import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isErrnoCode } from './config-lock.js';

export async function replaceFile(
  source: string,
  target: string,
  signal?: AbortSignal,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await rename(source, target);
    } catch (error) {
      if (
        process.platform !== 'win32' ||
        attempt >= 4 ||
        (!isErrnoCode(error, 'EPERM') && !isErrnoCode(error, 'EACCES'))
      )
        throw error;
      // Defender and indexing may hold a short-lived handle without delete sharing.
      await delay(15 * 2 ** attempt);
    }
  }
}

/**
 * Writes `text` to `file` so a reader sees the old file or the whole new one, never a torn one:
 * a temporary sibling is written and synced, then renamed over the target.
 */
export async function writeTextAtomic(
  file: string,
  text: string,
  mode = 0o600,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    signal?.throwIfAborted();
    const handle = await open(temporary, 'wx', mode);
    try {
      await handle.writeFile(text, { encoding: 'utf8', signal });
      await handle.sync();
    } finally {
      await handle.close();
    }
    await replaceFile(temporary, file, signal);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** `writeTextAtomic` for a JSON value. */
export async function atomicWrite(
  file: string,
  value: unknown,
  mode = 0o600,
  signal?: AbortSignal,
): Promise<void> {
  await writeTextAtomic(file, JSON.stringify(value), mode, signal);
}
