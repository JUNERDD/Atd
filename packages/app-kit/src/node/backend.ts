import { isLegacyAppId, isRuntimeId } from '@atd/agent-contracts';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isolatedLaunch, trustedEnvironment, writableTemp, type LaunchSpec } from './sandbox.js';
import { backendProfile, type RuntimeNetwork } from './seatbelt.js';
import { windowsRuntimePaths, type WindowsRuntimePaths } from './windows-runtime-paths.js';
import {
  isInside,
  runtimeToolchainDir,
  nodeBinary,
  realpath,
  type NodeBinary,
} from './toolchain.js';

/**
 * How the service launches a runtime child (a plugin runtime or an app backend, plan T3): app-kit's
 * `runtime/bootstrap.mjs <versionDir> <entry>` with cwd = the data directory and a Node IPC channel
 * on fd 3. The sandboxed tier adds OS isolation and Node's permission model. Both tiers support
 * limits on the V8 heap and background scheduling.
 */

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
  /** The service root directory strictly above store-owned `apps/` and `plugins/` trees. */
  serviceRoot?: string;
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

/** Complete launch configuration for `spawnSandboxChild`, including runtime IPC. */
export interface RuntimeSpawnSpec extends LaunchSpec {
  ipc: true;
  tier: RuntimeTier;
}

interface BackendLaunchOptions {
  versionDir: string;
  dataDir: string;
  runtimeDir: string;
  network: RuntimeNetwork;
  workDir: string;
  profileName: string;
  entry: string;
  entryArgs: string[];
  node: NodeBinary;
  windowsRuntime?: WindowsRuntimePaths;
  /** Node flags placed before the entry, such as the heap cap. */
  nodeFlags?: string[];
  env: RuntimeEnv;
  trusted?: boolean;
  background?: boolean;
}

/** The actual runtime sandbox and Node flags, also used by the startup self-check. */
export function backendLaunch(options: BackendLaunchOptions): LaunchSpec {
  const { versionDir, runtimeDir, dataDir, node, network } = options;
  return isolatedLaunch({
    ...options,
    cwd: dataDir,
    windowsIpcBootstrap: `--import=${pathToFileURL(path.join(runtimeDir, 'windows-ipc.mjs')).href}`,
    seatbelt: () => backendProfile({ versionDir, runtimeDir, dataDir, node, network }),
    readRoots: options.trusted ? [] : [versionDir, runtimeDir, node.realPath],
    writeRoots: options.trusted ? [] : [dataDir],
    executable: node.path,
    args: [
      ...(options.trusted
        ? []
        : [
            '--permission',
            // One flag per path: Node 24 grants nothing for a comma-separated list.
            `--allow-fs-read=${versionDir}`,
            `--allow-fs-read=${runtimeDir}`,
            `--allow-fs-read=${dataDir}`,
            `--allow-fs-write=${dataDir}`,
          ]),
      ...(options.nodeFlags ?? []),
      options.entry,
      ...options.entryArgs,
    ],
    env: options.trusted ? options.env : { ...writableTemp(dataDir), ...options.env },
  });
}

/** The entry's real path, which must be a file inside `versionDir` (no symlink out of it). */
function entryInside(versionDir: string, entry: string): string {
  const file = path.resolve(versionDir, entry);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile())
    throw new Error(`${versionDir} has no ${entry}.`);
  const real = realpath(file);
  if (!isInside(real, versionDir)) throw new Error(`${entry} leads outside ${versionDir}.`);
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
  const windowsRuntime =
    process.platform === 'win32'
      ? windowsRuntimePaths(options.versionDir, options.entry, options.dataDir, options.serviceRoot)
      : undefined;
  const versionDir = windowsRuntime?.code.path ?? realpath(options.versionDir);
  const entry = windowsRuntime
    ? path.relative(versionDir, windowsRuntime.entry.path)
    : entryInside(versionDir, options.entry);
  if (!windowsRuntime) fs.mkdirSync(options.dataDir, { recursive: true });
  const dataDir = windowsRuntime?.data.path ?? realpath(options.dataDir);
  const runtimeDir = runtimeToolchainDir();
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
  const trusted = options.tier === 'trusted';
  return {
    ...backendLaunch({
      versionDir,
      runtimeDir,
      dataDir,
      network: trusted ? 'internet' : options.network,
      workDir: options.profileDir,
      profileName: profileName(options.runtimeId, versionDir, options.network),
      entry: bootstrap,
      entryArgs: [versionDir, entry],
      node: nodeBinary(options.nodePath),
      ...(windowsRuntime ? { windowsRuntime } : {}),
      nodeFlags,
      env: trusted ? { ...trustedEnvironment(), ...env } : env,
      trusted,
      background: options.background ?? false,
    }),
    ipc: true,
    tier: options.tier,
  };
}
