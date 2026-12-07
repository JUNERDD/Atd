import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import {
  captureStorageCommand,
  runWithDirectoryPin,
  storageCommand,
} from './windows-storage-process.js';

export async function makeWindowsPrivateDir(dir: string): Promise<void> {
  await storageCommand('storage-private-dir', [path.toNamespacedPath(dir)]);
}

/** Validates an existing root in place or creates a new, private NTFS root. */
export async function prepareWindowsDataRoot(root: string): Promise<void> {
  await captureStorageCommand('storage-prepare-root', [path.toNamespacedPath(root)]);
}

/** Checks Windows ownership of the root and authority files without changing their ACLs. */
export async function checkWindowsDataRoot(root: string): Promise<void> {
  await captureStorageCommand('storage-check-root', [path.toNamespacedPath(root)]);
}

async function existing(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function protectExistingWindowsFile(file: string): Promise<void> {
  if (await existing(file)) await storageCommand('storage-protect', [path.toNamespacedPath(file)]);
}

export async function checkExistingWindowsPrivateFile(file: string): Promise<void> {
  if (await existing(file))
    await captureStorageCommand('storage-check-file', [path.toNamespacedPath(file)]);
}

type ReleaseWindowsLock = () => Promise<void>;

/** Opens the already-validated empty marker and holds an OS SQLite writer lock in this process. */
export function tryDatabaseLock(file: string): ReleaseWindowsLock | undefined {
  const database = new DatabaseSync(file);
  try {
    database.exec('BEGIN IMMEDIATE');
  } catch (error) {
    database.close();
    // SQLITE_BUSY is cross-process contention. Open, ACL, and other I/O errors stay visible.
    if (error instanceof Error && 'errcode' in error && error.errcode === 5) return undefined;
    throw error;
  }
  let released = false;
  return async () => {
    if (released) return;
    database.close();
    released = true;
  };
}

async function prepareLockFile(file: string): Promise<'ready' | 'busy'> {
  const status = await captureStorageCommand('storage-lock-file', [path.toNamespacedPath(file)]);
  if (status === 'ready' || status === 'busy') return status;
  throw new Error('Windows storage helper returned an invalid lock state.');
}

/** The transaction uses a local NTFS byte-range lock and the kernel releases it on process exit. */
export async function acquireWindowsFileLock(
  file: string,
  timeoutMs = 0,
  signal?: AbortSignal,
): Promise<ReleaseWindowsLock | undefined> {
  signal?.throwIfAborted();
  let state = await prepareLockFile(file);
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    signal?.throwIfAborted();
    if (state === 'ready') {
      const release = tryDatabaseLock(file);
      if (release) return release;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) return undefined;
    await delay(Math.min(remaining, 30), undefined, { signal });
    // Only the pre-SQLite Windows guard uses a no-sharing open on the marker.
    if (state === 'busy') state = await prepareLockFile(file);
  }
}

/** Profiles with the same service ID share Credential Manager, even across data roots. */
export async function withWindowsKeyringLock<T>(
  service: string,
  operation: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const name = createHash('sha256').update(service).digest('hex');
  const dir = await captureStorageCommand('storage-keyring-dir', []);
  if (!path.isAbsolute(dir)) throw new Error('Windows credential lock directory is invalid.');
  const release = await acquireWindowsFileLock(path.join(dir, name), 10_000, signal);
  if (!release) throw new Error('Timed out waiting to update the Windows credential keys.');
  try {
    signal?.throwIfAborted();
    return await operation();
  } finally {
    await release();
  }
}

/** Installs the private DACL and pins the directory until the operation finishes. */
export function withWindowsPrivateDirectory<T>(
  dir: string,
  operation: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return runWithDirectoryPin(dir, operation, signal);
}
