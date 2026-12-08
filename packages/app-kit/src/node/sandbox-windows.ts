import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RuntimeNetwork } from './seatbelt.js';
import { isInside } from './toolchain.js';
import { windowsBrokerEnvironment } from './windows-broker.js';
import {
  canonicalizeWindowsPluginDataDir,
  type WindowsRuntimePaths,
} from './windows-runtime-paths.js';

const CAPSULE_COMMAND_TIMEOUT_MS = 7_000;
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

/** Create a plugin's data directory using the same no-follow traversal as runtime launch. */
export function prepareWindowsRuntimeData(directory: string, serviceRoot?: string): Promise<void> {
  const command = resolveWindowsSandboxHelper();
  const target = canonicalizeWindowsPluginDataDir(directory, serviceRoot);
  return new Promise((resolve, reject) => {
    const child = spawn(command, ['runtime-prepare-data', path.toNamespacedPath(target)], {
      cwd: path.dirname(command),
      env: { SystemRoot: process.env.SystemRoot },
      stdio: 'ignore',
      windowsHide: true,
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) resolve();
      else
        reject(
          new Error(
            `Could not prepare the Windows plugin data directory ${directory} (helper exit ${code ?? signal}).`,
          ),
        );
    });
  });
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
  runtime?: WindowsRuntimePaths;
}

export interface WindowsLaunch {
  command: string;
  cwd: string;
  args: string[];
  env: Record<string, string>;
  profilePath: string;
  cleanup: () => Promise<void>;
  supervised: true;
}

function localAppData(): string {
  const local = process.env.LOCALAPPDATA;
  if (!local || !path.isAbsolute(local))
    throw new Error('The Windows sandbox requires LOCALAPPDATA.');
  return fs.realpathSync.native(local);
}

function capsuleCommand(
  helper: string,
  local: string,
  action: 'capsule-prepare' | 'capsule-release',
  id: string,
): void {
  const result = spawnSync(helper, [action, id], {
    env: { SystemRoot: process.env.SystemRoot, LOCALAPPDATA: local },
    stdio: 'ignore',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`The Windows sandbox could not ${action} (exit ${result.status}).`);
}

async function releaseCapsule(helper: string, local: string, id: string): Promise<void> {
  const release = () =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(helper, ['capsule-release', id], {
        env: { SystemRoot: process.env.SystemRoot, LOCALAPPDATA: local },
        stdio: 'ignore',
        windowsHide: true,
        timeout: CAPSULE_COMMAND_TIMEOUT_MS,
        killSignal: 'SIGKILL',
      });
      child.once('error', reject);
      child.once('close', (code, signal) => {
        if (code === 0) resolve();
        else
          reject(
            new Error(
              `The Windows sandbox could not release its capsule (exit ${code ?? signal}).`,
            ),
          );
      });
    });

  // A terminated helper may have exited before recording the release or during deletion.
  await release().catch(() => release());
}

function privateCapsule(helper: string, local: string) {
  const id = randomBytes(16).toString('hex');
  const name = `launch-${id}`;
  capsuleCommand(helper, local, 'capsule-prepare', id);
  const cleanup = () => capsuleCommand(helper, local, 'capsule-release', id);
  try {
    const base = path.join(local, 'atd-sandbox-launches-v1');
    const ownerPrefix = `owner-${process.pid}-`;
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (
        !entry.isDirectory() ||
        !entry.name.startsWith(ownerPrefix) ||
        !/^[1-9][0-9]*$/.test(entry.name.slice(ownerPrefix.length))
      )
        continue;
      const directory = path.join(base, entry.name, name);
      if (fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory())
        return { id, directory, cleanup };
    }
    throw new Error('The Windows sandbox did not publish a private launch capsule.');
  } catch (error) {
    cleanup();
    throw error;
  }
}

/** A policy is private to one launch and is created outside all job data roots. */
export function windowsLaunch(options: WindowsPolicyOptions): WindowsLaunch {
  const command = resolveWindowsSandboxHelper();
  const cwd = options.runtime?.data.path ?? fs.realpathSync.native(options.cwd);
  const local = localAppData();
  const { id, directory, cleanup } = privateCapsule(command, local);
  const profilePath = path.join(directory, 'policy.json');
  try {
    const [exe, ...args] = options.argv;
    if (!exe) throw new Error('The Windows sandbox requires an executable.');
    const normalize = (root: string) =>
      root === options.runtime?.code.path || root === options.runtime?.data.path
        ? root
        : fs.realpathSync.native(root);
    const readRoots = [...new Set(options.readRoots.map(normalize))];
    const writeRoots = [...new Set(options.writeRoots.map(normalize))];
    const capsule = fs.realpathSync.native(directory);
    for (const root of [...readRoots, ...writeRoots]) {
      if (isInside(capsule, root))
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
      ...(options.runtime ? { runtime: options.runtime } : {}),
      argv: [fs.realpathSync.native(exe), ...args],
    };
    fs.writeFileSync(profilePath, JSON.stringify(policy), { flag: 'wx', mode: 0o600 });
    const env = {
      LOCALAPPDATA: local,
      ...(options.env.SystemRoot ? { SystemRoot: options.env.SystemRoot } : {}),
      ...windowsBrokerEnvironment(),
    };
    return {
      command,
      // Only the verified worker uses the runtime's cwd.
      cwd: path.dirname(command),
      args: ['run', '--policy', profilePath],
      env,
      profilePath,
      cleanup: () => releaseCapsule(command, local, id),
      supervised: true,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
