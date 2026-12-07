import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../../', import.meta.url));

export const hashBytes = (bytes) => createHash('sha256').update(bytes).digest('hex');

export const byPath = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

// SQLite's local writer lock releases automatically if a build process exits.
export async function withBuildLock(file, action, { signal, timeout = 10_000 } = {}) {
  signal?.throwIfAborted();
  const database = new DatabaseSync(file);
  const deadline = performance.now() + timeout;
  try {
    for (;;) {
      signal?.throwIfAborted();
      try {
        database.exec('BEGIN IMMEDIATE');
        break;
      } catch (error) {
        if (error.errcode !== 5) throw error; // SQLITE_BUSY
        const remaining = deadline - performance.now();
        if (remaining <= 0)
          throw new Error(`Timed out waiting for the Windows build lock: ${file}`, {
            cause: error,
          });
        await delay(Math.min(remaining, 30), undefined, { signal });
      }
    }
    return await action();
  } finally {
    database.close();
  }
}

export function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: 'inherit',
      windowsHide: true,
      ...options,
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with ${signal ?? code}`));
    });
  });
}
