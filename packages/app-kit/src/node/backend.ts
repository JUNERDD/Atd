import { isLegacyAppId, isRuntimeId } from '@atd/agent-contracts';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { backendProfile, SANDBOX_EXEC, writeProfile, type RuntimeNetwork } from './seatbelt.js';
import { loadToolchain, nodeBinary, realpath } from './toolchain.js';

/**
 * How the service launches a runtime child (a plugin runtime or an app backend, plan T3): app-kit's
 * `runtime/bootstrap.mjs <versionDir> <entry>` with cwd = the data directory and a Node IPC channel
 * on fd 3. The sandboxed tier runs it as `sandbox-exec -f <profile> node --permission
 * --allow-fs-read=<versionDir> --allow-fs-read=<runtimeDir> --allow-fs-read=<dataDir>
 * --allow-fs-write=<dataDir>`, with no `--allow-child-process`, `--allow-worker` or
 * `--allow-addons`; the trusted tier (D6) runs plain `node`. Limits apply to both: a V8 heap cap
 * and, through `taskpolicy`, background QoS (D16), which the process and its children inherit.
 */

export const TASKPOLICY = '/usr/sbin/taskpolicy';

/** `sandboxed` is the default; `trusted` only after the user trusted the code (D6). */
export type RuntimeTier = 'sandboxed' | 'trusted';

export interface RuntimeSpawnOptions {
  /** A plugin id or a legacy app id (`RuntimeId`). */
  runtimeId: string;
  /** The revision or version directory holding the code; read-only to the runtime. */
  versionDir: string;
  /** The entry module, relative to `versionDir` (`server/index.mjs` for app backends). */
  entry: string;
  /** The runtime's own directory; created if missing. Its only writable place when sandboxed. */
  dataDir: string;
  /** Where a sandboxed runtime's generated profile is written. */
  profileDir: string;
  tier: RuntimeTier;
  /** The sandboxed tier's network (seatbelt.ts); ignored for the trusted tier. */
  network: RuntimeNetwork;
  /** `--max-old-space-size` in MiB; absent keeps V8's default. */
  maxOldSpaceMiB?: number;
  /** Clamp the process to background QoS. */
  background?: boolean;
  /** The Node binary; defaults to the service's own. */
  nodePath?: string;
  /** `LANG`; defaults to the service's, else `en_US.UTF-8`. */
  lang?: string;
  /** `TZ`; defaults to the service's resolved time zone. */
  timeZone?: string;
}

/**
 * A fresh environment, never `process.env` (the user's shell environment holds API keys) and never
 * `NODE_OPTIONS`, which can widen the permission model (T1: `NODE_OPTIONS=--allow-fs-read=*`).
 * `ATD_APP_ID` repeats the id for app backends. `ATD_RUNTIME_NETWORK` tells the bootstrap whether
 * the process can reach the network itself (`internet`, also for the trusted tier) or not
 * (`denied`), so its global `fetch` can fail with a pointer to `net.fetch` instead of a socket
 * error. The trusted tier also gets `PATH`, `HOME` and `TMPDIR`, as an approved stdio MCP server
 * does, so the tools it may run resolve.
 */
export type RuntimeEnv = Record<string, string>;

/** Pass to `child_process.spawn(command, args, { env, cwd, stdio })` as is. */
export interface RuntimeSpawnSpec {
  command: string;
  args: string[];
  env: RuntimeEnv;
  cwd: string;
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'];
  tier: RuntimeTier;
  /** The Seatbelt profile of a sandboxed runtime. */
  profilePath?: string;
}

interface CommandOptions {
  versionDir: string;
  dataDir: string;
  profilePath: string;
  entry: string;
  entryArgs: string[];
  nodePath: string | undefined;
  /** Node flags placed before the entry, such as the heap cap. */
  nodeFlags?: string[];
}

/** The sandbox-exec argv around `node --permission … <entry>`, shared with the self-check. */
function sandboxedNodeArgs(options: CommandOptions & { runtimeDir: string }): string[] {
  const node = nodeBinary(options.nodePath);
  return [
    '-f',
    options.profilePath,
    node.path,
    '--permission',
    // One flag per path: Node 24 grants nothing for a comma-separated list.
    `--allow-fs-read=${options.versionDir}`,
    `--allow-fs-read=${options.runtimeDir}`,
    `--allow-fs-read=${options.dataDir}`,
    `--allow-fs-write=${options.dataDir}`,
    ...(options.nodeFlags ?? []),
    options.entry,
    ...options.entryArgs,
  ];
}

function writeBackendProfile(
  profileDir: string,
  name: string,
  dirs: { versionDir: string; runtimeDir: string; dataDir: string; network: RuntimeNetwork },
  nodePath: string | undefined,
): string {
  return writeProfile(profileDir, name, backendProfile({ ...dirs, node: nodeBinary(nodePath) }));
}

/** The entry's real path, which must be a file inside `versionDir` (no symlink out of it). */
function entryInside(versionDir: string, entry: string): string {
  const file = path.resolve(versionDir, entry);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile())
    throw new Error(`${versionDir} has no ${entry}.`);
  const real = realpath(file);
  if (!real.startsWith(versionDir + path.sep))
    throw new Error(`${entry} leads outside ${versionDir}.`);
  return path.relative(versionDir, real);
}

/**
 * One profile per runtime, code directory and network, so two processes starting at once (two
 * revisions, or one revision before and after its network grant changed) never overwrite each
 * other's profile before `sandbox-exec` reads it.
 */
function profileName(runtimeId: string, versionDir: string, network: RuntimeNetwork): string {
  const digest = createHash('sha256').update(versionDir).digest('hex').slice(0, 12);
  return `runtime-${runtimeId}-${digest}-${network}.sb`;
}

/** Writes the sandboxed runtime's profile if it needs one and returns how to spawn the runtime. */
export function runtimeSpawnSpec(options: RuntimeSpawnOptions): RuntimeSpawnSpec {
  if (!isRuntimeId(options.runtimeId)) throw new Error(`Invalid runtime id: ${options.runtimeId}`);
  const versionDir = realpath(options.versionDir);
  const entry = entryInside(versionDir, options.entry);
  fs.mkdirSync(options.dataDir, { recursive: true });
  const dataDir = realpath(options.dataDir);
  const runtimeDir = loadToolchain().runtimeDir;
  const bootstrap = path.join(runtimeDir, 'bootstrap.mjs');
  const nodeFlags =
    options.maxOldSpaceMiB === undefined ? [] : [`--max-old-space-size=${options.maxOldSpaceMiB}`];
  const env: RuntimeEnv = {
    LANG: options.lang ?? process.env.LANG ?? 'en_US.UTF-8',
    TZ: options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    ATD_RUNTIME_ID: options.runtimeId,
    ...(isLegacyAppId(options.runtimeId) ? { ATD_APP_ID: options.runtimeId } : {}),
    ATD_RUNTIME_NETWORK: options.tier === 'trusted' ? 'internet' : options.network,
  };
  let command: string;
  let args: string[];
  let profilePath: string | undefined;
  if (options.tier === 'trusted') {
    command = nodeBinary(options.nodePath).path;
    args = [...nodeFlags, bootstrap, versionDir, entry];
    for (const key of ['PATH', 'HOME', 'TMPDIR'] as const) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
  } else {
    profilePath = writeBackendProfile(
      options.profileDir,
      profileName(options.runtimeId, versionDir, options.network),
      { versionDir, runtimeDir, dataDir, network: options.network },
      options.nodePath,
    );
    command = SANDBOX_EXEC;
    args = sandboxedNodeArgs({
      versionDir,
      runtimeDir,
      dataDir,
      profilePath,
      entry: bootstrap,
      entryArgs: [versionDir, entry],
      nodePath: options.nodePath,
      nodeFlags,
    });
  }
  if (options.background) {
    args = ['-c', 'background', command, ...args];
    command = TASKPOLICY;
  }
  return {
    command,
    args,
    env,
    cwd: dataDir,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    tier: options.tier,
    ...(profilePath === undefined ? {} : { profilePath }),
  };
}

/** Exported for the self-check, which runs a probe under the same profile and flags. */
export const internal = { sandboxedNodeArgs, writeBackendProfile };
