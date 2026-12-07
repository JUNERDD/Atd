import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RuntimeNetwork } from './seatbelt.js';

const HELPER = 'atd-sandbox-helper.exe';
const WORKSPACE = fileURLToPath(new URL('../../../..', import.meta.url));

function existsFile(file: string): boolean {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** Locate the native helper without consulting the working directory or PATH. */
export function resolveWindowsSandboxHelper(): string {
  return locateWindowsSandboxHelper(
    process.execPath,
    WORKSPACE,
    process.env.AI_WINDOWS_SANDBOX_HELPER,
  );
}

function installationDir(node: string): string | undefined {
  const nodeDir = path.dirname(node);
  const resources = path.dirname(nodeDir);
  if (
    path.basename(node).toLowerCase() === 'node.exe' &&
    path.basename(nodeDir).toLowerCase() === 'node' &&
    path.basename(resources).toLowerCase() === 'resources'
  )
    return path.dirname(resources);
  return undefined;
}

export function locateWindowsSandboxHelper(
  node: string,
  workspace: string,
  override?: string,
): string {
  const install = installationDir(node);
  if (install !== undefined) {
    const installed = path.join(install, HELPER);
    if (!fs.lstatSync(installed, { throwIfNoEntry: false })?.isFile())
      throw new Error('The packaged Windows sandbox helper is missing.');
    return fs.realpathSync.native(installed);
  }

  if (
    !existsFile(path.join(workspace, 'pnpm-workspace.yaml')) ||
    !existsFile(
      path.join(workspace, 'apps', 'windows', 'crates', 'ai-win-sandbox-helper', 'Cargo.toml'),
    )
  )
    throw new Error('The Windows sandbox helper was not found in an installation or checkout.');

  if (override !== undefined) {
    if (!path.isAbsolute(override) || !existsFile(override))
      throw new Error('AI_WINDOWS_SANDBOX_HELPER must name an existing absolute executable path.');
    return fs.realpathSync.native(override);
  }
  const debug = path.join(workspace, 'target', 'debug', HELPER);
  if (existsFile(debug)) return fs.realpathSync.native(debug);
  throw new Error(
    'The Windows sandbox helper was not found. Build it or set AI_WINDOWS_SANDBOX_HELPER to its absolute path.',
  );
}

export interface WindowsPolicyOptions {
  cwd: string;
  readRoots: readonly string[];
  writeRoots: readonly string[];
  network: RuntimeNetwork;
  env: Record<string, string>;
  argv: readonly string[];
  trusted?: boolean;
  lowPriority: boolean;
}

export interface WindowsLaunch {
  command: string;
  cwd: string;
  args: string[];
  env: Record<string, string>;
  profilePath: string;
  cleanup: () => void;
  supervised: true;
}

function localAppData(): string {
  const local = process.env.LOCALAPPDATA;
  if (!local || !path.isAbsolute(local))
    throw new Error('The Windows sandbox requires LOCALAPPDATA.');
  return fs.realpathSync.native(local);
}

function privateCapsule(helper: string, local: string): string {
  const base = path.join(local, 'atd-sandbox-launches-v1');
  const secured = spawnSync(helper, ['storage-private-dir', path.toNamespacedPath(base)], {
    stdio: 'ignore',
    windowsHide: true,
  });
  if (secured.error) throw secured.error;
  if (secured.status !== 0)
    throw new Error(
      `Could not secure the Windows sandbox launch directory (exit ${secured.status}).`,
    );
  const directory = path.join(base, `launch-${randomBytes(16).toString('hex')}`);
  fs.mkdirSync(directory, { mode: 0o700 });
  return directory;
}

/** A policy is private to one launch and is created outside all job data roots. */
export function windowsLaunch(options: WindowsPolicyOptions): WindowsLaunch {
  const command = resolveWindowsSandboxHelper();
  const broker = process.env.ATD_WINDOWS_SANDBOX_BROKER;
  const cwd = fs.realpathSync.native(options.cwd);
  const local = localAppData();
  const directory = privateCapsule(command, local);
  const profilePath = path.join(directory, 'policy.json');
  const cleanup = () => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  try {
    const [exe, ...args] = options.argv;
    if (!exe) throw new Error('The Windows sandbox requires an executable.');
    const readRoots = [...new Set(options.readRoots.map((root) => fs.realpathSync.native(root)))];
    const writeRoots = [...new Set(options.writeRoots.map((root) => fs.realpathSync.native(root)))];
    const capsule = fs.realpathSync.native(directory);
    for (const root of [...readRoots, ...writeRoots]) {
      const relative = path.relative(root, capsule);
      if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
        throw new Error('The Windows sandbox launch directory overlaps a target access root.');
    }
    const policy = {
      cwd,
      mode: options.trusted ? 'job-only' : 'appcontainer',
      readRoots,
      writeRoots,
      network: options.network,
      maxProcesses: options.trusted ? 0 : 1,
      lowPriority: options.lowPriority,
      env: options.env,
      argv: [fs.realpathSync.native(exe), ...args],
    };
    fs.writeFileSync(profilePath, JSON.stringify(policy), { flag: 'wx', mode: 0o600 });
    const env = {
      LOCALAPPDATA: local,
      ...(options.env.SystemRoot ? { SystemRoot: options.env.SystemRoot } : {}),
      ...(broker ? { ATD_WINDOWS_SANDBOX_BROKER: broker } : {}),
    };
    return {
      command,
      cwd,
      args: ['run', '--policy', profilePath],
      env,
      profilePath,
      cleanup,
      supervised: true,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
