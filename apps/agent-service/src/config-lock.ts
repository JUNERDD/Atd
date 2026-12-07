import { execFile } from 'node:child_process';
import { mkdir, readFile, readlink, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse } from '@atd/agent-contracts';
import { Type, type Static } from 'typebox';
import { scrubPersonalPaths } from './diagnostics/scrub-paths.js';
import { windowsProcessCreated } from './local-endpoint.js';
import type { ServicePaths } from './storage.js';
import { acquireWindowsFileLock, prepareWindowsDataRoot } from './windows-storage.js';

const execFileAsync = promisify(execFile);

const LockFileSchema = Type.Object(
  {
    version: Type.Literal(1),
    pid: Type.Integer({ minimum: 1 }),
    startedAt: Type.String(),
    command: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    imagePath: Type.Optional(Type.String({ minLength: 1 })),
    processCreated: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{1,19}$' })),
  },
  { additionalProperties: false },
);

export interface ConfigRecoveryState {
  corruptLockRecovered: boolean;
  staleLockReclaimed: boolean;
  serviceFileRecreated: boolean;
  tokenRotated: boolean;
  lastRecoveredAt: string | null;
}

const recoveryState: ConfigRecoveryState = {
  corruptLockRecovered: false,
  staleLockReclaimed: false,
  serviceFileRecreated: false,
  tokenRotated: false,
  lastRecoveredAt: null,
};

/** Returns a readonly snapshot of startup lock/state self-healing actions. */
export function getConfigRecoveryState(): ConfigRecoveryState {
  return { ...recoveryState };
}

/** Resets startup recovery tracking; intended for isolated unit tests. */
export function resetConfigRecoveryStateForTests(): void {
  recoveryState.corruptLockRecovered = false;
  recoveryState.staleLockReclaimed = false;
  recoveryState.serviceFileRecreated = false;
  recoveryState.tokenRotated = false;
  recoveryState.lastRecoveredAt = null;
}

export function noteConfigRecovery(flag: keyof Omit<ConfigRecoveryState, 'lastRecoveredAt'>): void {
  recoveryState[flag] = true;
  recoveryState.lastRecoveredAt = new Date().toISOString();
}

export const isCorruptConfigError = (error: unknown): boolean =>
  error instanceof SyntaxError || error instanceof TypeError;

export const isErrnoCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code;

function matchesServiceExecutable(comm: string, expectedCommand?: string): boolean {
  const actual = path.basename(comm.trim()).toLowerCase();
  if (!actual) return false;
  if (expectedCommand) {
    const expected = path.basename(expectedCommand.trim()).toLowerCase();
    return actual === expected || actual.startsWith(expected);
  }
  const ownExec = path.basename(process.execPath).toLowerCase();
  return (
    actual === ownExec ||
    actual === 'node' ||
    actual === 'nodejs' ||
    actual === 'agent-service' ||
    actual.startsWith('node')
  );
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isErrnoCode(error, 'EPERM');
  }
}

/** Checks both PID liveness and executable identity to guard against same-UID PID reuse. */
export async function isLockHolderAlive(pid: number, expectedCommand?: string): Promise<boolean> {
  if (!isPidAlive(pid)) return false;
  if (process.platform === 'win32')
    throw new Error('Windows service ownership is determined by the exclusive file handle.');
  try {
    // Linux comm is a mutable, length-limited thread name. The lock records the executable.
    if (process.platform === 'linux') {
      return matchesServiceExecutable(await readlink(`/proc/${pid}/exe`), expectedCommand);
    }
    const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'comm='], {
      timeout: 1000,
    });
    const comm = stdout.trim();
    return comm ? matchesServiceExecutable(comm, expectedCommand) : isPidAlive(pid);
  } catch {
    // An unreadable executable or failed ps lookup is insufficient to reclaim a live lock.
    return isPidAlive(pid);
  }
}

interface WindowsLock {
  release: () => Promise<void>;
  pending?: Promise<void>;
}

const windowsLocks = new Map<string, WindowsLock>();

async function readLock(file: string): Promise<Static<typeof LockFileSchema> | null> {
  try {
    return parse(LockFileSchema, JSON.parse(await readFile(file, 'utf8')));
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) return null;
    if (!isCorruptConfigError(error)) throw error;
    noteConfigRecovery('corruptLockRecovered');
    return null;
  }
}

function ownerError(root: string, pid?: number): Error {
  return new Error(
    `Another agent service${pid ? ` (pid ${pid})` : ''} owns ${scrubPersonalPaths(root)}.`,
  );
}

function lockMetadata() {
  return {
    version: 1,
    pid: process.pid,
    startedAt: new Date(Date.now() - process.uptime() * 1_000).toISOString(),
    command: path.basename(process.execPath),
    ...(process.platform === 'win32' ? { imagePath: process.execPath } : {}),
  };
}

async function acquireWindowsDataDirLock(
  paths: ServicePaths,
  writeLock: (file: string, value: unknown, mode: number) => Promise<void>,
): Promise<void> {
  await prepareWindowsDataRoot(paths.root);
  const root = await realpath(paths.root);
  const release = await acquireWindowsFileLock(path.join(root, '.service-owner'));
  if (!release) {
    // Owner information is for diagnostics. The kernel lock alone decides ownership.
    const owner = await readLock(paths.lockFile).catch(() => null);
    throw ownerError(root, owner?.pid);
  }
  windowsLocks.set(root, { release });
  try {
    if (await readLock(paths.lockFile)) noteConfigRecovery('staleLockReclaimed');
    await writeLock(
      paths.lockFile,
      {
        ...lockMetadata(),
        processCreated: await windowsProcessCreated(process.pid),
      },
      0o600,
    );
  } catch (error) {
    try {
      await releaseDataDirLock(paths);
    } catch (releaseError) {
      throw new AggregateError(
        [error, releaseError],
        'Failed to write or release the service lock.',
      );
    }
    throw error;
  }
}

/** Acquires the dataDir owner lock; recovers corrupt/stale locks and throws for a live owner. */
export async function acquireDataDirLock(
  paths: ServicePaths,
  writeLock: (file: string, value: unknown, mode: number) => Promise<void>,
): Promise<void> {
  if (process.platform === 'win32') return acquireWindowsDataDirLock(paths, writeLock);
  await mkdir(path.dirname(paths.lockFile), { recursive: true });

  const lock = await readLock(paths.lockFile);
  if (lock) {
    if (await isLockHolderAlive(lock.pid, lock.command)) throw ownerError(paths.root, lock.pid);
    noteConfigRecovery('staleLockReclaimed');
  }
  await writeLock(paths.lockFile, lockMetadata(), 0o600);
}

export async function releaseDataDirLock(paths: ServicePaths): Promise<void> {
  if (process.platform !== 'win32') return rm(paths.lockFile, { force: true });
  const root = await realpath(paths.root);
  const lock = windowsLocks.get(root);
  if (!lock) return;
  lock.pending ??= (async () => {
    try {
      await rm(paths.lockFile, { force: true });
    } finally {
      await lock.release();
      if (windowsLocks.get(root) === lock) windowsLocks.delete(root);
    }
  })();
  try {
    await lock.pending;
  } finally {
    // A failed close retains the OS lock and permits a later shutdown attempt to retry.
    delete lock.pending;
  }
}
