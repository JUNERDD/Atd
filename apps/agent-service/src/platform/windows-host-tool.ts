import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { lstat, mkdtemp, open, readFile, rm, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = 'atd-sandbox-helper.exe';
const WORKSPACE = fileURLToPath(new URL('../../../..', import.meta.url));

let cachedTempRoot: string | undefined;
let inflightTempRoot: Promise<string> | undefined;
const createdTempRoots = new Set<string>();
let exitCleanupRegistered = false;

function registerTempRootExitCleanup(): void {
  if (exitCleanupRegistered) return;
  exitCleanupRegistered = true;
  process.once('exit', () => {
    for (const dir of createdTempRoots) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort process-exit cleanup.
      }
    }
  });
}

function existsFile(file: string): boolean {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
}

function installationDir(node: string): string | undefined {
  const nodeDir = path.dirname(node);
  const resources = path.dirname(nodeDir);
  if (
    path.basename(node).toLowerCase() === 'node.exe' &&
    path.basename(nodeDir).toLowerCase() === 'node' &&
    path.basename(resources).toLowerCase() === 'resources'
  ) {
    return path.dirname(resources);
  }
  return undefined;
}

/** Locate `atd-sandbox-helper.exe` in a packaged installation or verified checkout. */
export function locateWindowsHostHelper(
  node: string = process.execPath,
  workspace: string = WORKSPACE,
  override: string | undefined = process.env.AI_WINDOWS_SANDBOX_HELPER,
): string {
  const install = installationDir(node);
  if (install !== undefined) {
    const installed = path.join(install, HELPER);
    if (!fs.lstatSync(installed, { throwIfNoEntry: false })?.isFile()) {
      throw new Error('The packaged Windows sandbox helper is missing.');
    }
    return fs.realpathSync.native(installed);
  }

  if (
    !existsFile(path.join(workspace, 'pnpm-workspace.yaml')) ||
    !existsFile(
      path.join(workspace, 'apps', 'windows', 'crates', 'ai-win-sandbox-helper', 'Cargo.toml'),
    )
  ) {
    throw new Error('The Windows sandbox helper was not found in an installation or checkout.');
  }

  if (override !== undefined) {
    if (!path.isAbsolute(override) || !existsFile(override)) {
      throw new Error('AI_WINDOWS_SANDBOX_HELPER must name an existing absolute executable path.');
    }
    return fs.realpathSync.native(override);
  }

  for (const profile of ['debug', 'release']) {
    const built = path.join(workspace, 'target', profile, HELPER);
    if (existsFile(built)) return fs.realpathSync.native(built);
  }

  throw new Error(
    'The Windows sandbox helper was not found. Build it or set AI_WINDOWS_SANDBOX_HELPER to its absolute path.',
  );
}

/** Resolve the host helper path without consulting PATH or the current working directory. */
export function resolveWindowsHostHelper(): string {
  return locateWindowsHostHelper();
}

/**
 * Start a `atd-sandbox-helper.exe` subcommand with regular file descriptors or `'ignore'` so
 * Node/libuv never creates default-ACL named pipes on Windows.
 */
export function startWindowsHostCommand(
  command: string,
  args: readonly string[],
  output?: number,
): { child: ChildProcess; done: Promise<Error | undefined> } {
  const helper = resolveWindowsHostHelper();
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

/** Create a current-user-only temporary directory for regular-file stdout/stderr redirection. */
export async function prepareWindowsPrivateTempDir(prefix = 'atd-host-tool'): Promise<string> {
  if (process.platform !== 'win32') {
    return mkdtemp(path.join(tmpdir(), `${prefix}-`));
  }
  const dir = path.join(tmpdir(), `${prefix}-${randomUUID()}`);
  const { done } = startWindowsHostCommand('storage-prepare-directory', [
    path.toNamespacedPath(dir),
  ]);
  const error = await done;
  if (error) throw error;
  return dir;
}

/**
 * Return the process-lifetime private temporary root directory, re-verifying via `lstat` before
 * reuse and recreating it if missing or replaced.
 */
export async function ensureWindowsPrivateTempRoot(): Promise<string> {
  if (cachedTempRoot !== undefined) {
    const stat = await lstat(cachedTempRoot).catch(() => undefined);
    if (stat?.isDirectory() && !stat.isSymbolicLink()) {
      return cachedTempRoot;
    }
    cachedTempRoot = undefined;
  }
  if (inflightTempRoot !== undefined) {
    return inflightTempRoot;
  }
  inflightTempRoot = (async () => {
    const dir = await prepareWindowsPrivateTempDir('atd-host-tool');
    const stat = await lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      throw new Error('Windows private temporary directory could not be verified.');
    }
    createdTempRoots.add(dir);
    registerTempRootExitCleanup();
    cachedTempRoot = dir;
    return dir;
  })().finally(() => {
    inflightTempRoot = undefined;
  });
  return inflightTempRoot;
}

/** Allocate a unique private regular file inside the cached process-lifetime temporary root. */
export async function openWindowsPrivateTempFile(
  prefix = 'capture',
): Promise<{ path: string; handle: FileHandle }> {
  const name = `${prefix}-${randomUUID()}`;
  let root = await ensureWindowsPrivateTempRoot();
  let filePath = path.join(root, name);
  try {
    return { path: filePath, handle: await open(filePath, 'wx+', 0o600) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
    if (cachedTempRoot === root) cachedTempRoot = undefined;
    root = await ensureWindowsPrivateTempRoot();
    filePath = path.join(root, name);
    return { path: filePath, handle: await open(filePath, 'wx+', 0o600) };
  }
}

export interface WindowsRedirectedOptions {
  timeoutMs: number;
  maxBuffer: number;
  signal?: AbortSignal;
  failureMessage?: string;
  oversizeMessage?: string;
  formatError?: (detail: string, code: number | null, signal: NodeJS.Signals | null) => string;
}

export interface WindowsRedirectedResult {
  stdout: Buffer;
  stderr: Buffer;
}

/**
 * Run a Windows executable with stdout and stderr redirected to private regular files rather than
 * libuv named pipes, enforcing `timeoutMs`, `signal`, and `maxBuffer`.
 */
export async function runWindowsRedirectedProcess(
  exe: string,
  args: readonly string[],
  options: WindowsRedirectedOptions,
): Promise<WindowsRedirectedResult> {
  options.signal?.throwIfAborted();
  const stdout = await openWindowsPrivateTempFile('stdout');
  try {
    const stderr = await openWindowsPrivateTempFile('stderr');
    try {
      try {
        const { code, closeSignal } = await new Promise<{
          code: number | null;
          closeSignal: NodeJS.Signals | null;
        }>((resolve, reject) => {
          const child = spawn(exe, args, {
            stdio: ['ignore', stdout.handle.fd, stderr.handle.fd],
            windowsHide: true,
            timeout: options.timeoutMs,
            killSignal: 'SIGKILL',
            ...(options.signal ? { signal: options.signal } : {}),
          });
          let failure: Error | undefined;
          child.once('error', (error) => {
            failure = error;
          });
          child.once('close', (exit, sig) => {
            if (failure) reject(failure);
            else resolve({ code: exit, closeSignal: sig });
          });
        });
        options.signal?.throwIfAborted();
        if (
          (await stderr.handle.stat()).size > options.maxBuffer ||
          (await stdout.handle.stat()).size > options.maxBuffer
        ) {
          throw new Error(options.oversizeMessage ?? 'Windows host tool output is too large.');
        }
        const outBytes = await readFile(stdout.path);
        const errBytes = await readFile(stderr.path);
        if (code !== 0) {
          const detail = errBytes.toString('utf8').trim() || outBytes.toString('utf8').trim();
          const message = options.formatError
            ? options.formatError(detail, code, closeSignal)
            : detail ||
              options.failureMessage ||
              `Windows host tool failed (exit ${code ?? closeSignal}).`;
          throw new Error(message);
        }
        return { stdout: outBytes, stderr: errBytes };
      } finally {
        await stderr.handle.close();
      }
    } finally {
      await rm(stderr.path, { force: true }).catch(() => undefined);
    }
  } finally {
    await stdout.handle.close().catch(() => undefined);
    await rm(stdout.path, { force: true }).catch(() => undefined);
  }
}

/** Run `atd-sandbox-helper.exe` with regular-file-redirected stdout/stderr. */
export async function runWindowsHostHelper(
  args: readonly string[],
  options: WindowsRedirectedOptions,
): Promise<WindowsRedirectedResult> {
  return runWindowsRedirectedProcess(resolveWindowsHostHelper(), args, options);
}
