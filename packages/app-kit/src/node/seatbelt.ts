import fs from 'node:fs';
import path from 'node:path';
import type { NodeBinary } from './toolchain.js';
import { realpath } from './toolchain.js';

/**
 * macOS Seatbelt (`sandbox-exec`) profiles for the processes that touch agent-written code or
 * third-party packages: sandboxed runtimes (plugin runtimes and app backends), the builder, `tsc`
 * and the npm installer. Each runs under
 * Node's permission model too where it is
 * a Node process, and both layers are needed (T1): the permission model does not confine
 * `node:sqlite` (open/ATTACH/VACUUM INTO/backup write anywhere), `process.kill`, the network, or
 * any native addon (`--allow-addons`, which rolldown, lightningcss and oxide need, lets native
 * code read and write freely); Seatbelt does not know Node's module semantics. Profiles are
 * path-based, so every path in them is a realpath; they start from `allow default` and deny the
 * classes of operation that matter, which keeps system frameworks working.
 */

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** A Seatbelt string literal; paths with quotes, backslashes or control characters are refused. */
function str(value: string): string {
  if (/["\\\p{Cc}]/u.test(value))
    throw new Error(`Unsupported character in sandbox path: ${value}`);
  return `"${value}"`;
}

const subpaths = (dirs: string[]) => dirs.map((dir) => `(subpath ${str(dir)})`).join(' ');

/** Writes only to `dirs` plus the device files every process needs. */
function writesOnly(dirs: string[]): string[] {
  return [
    '(deny file-write*)',
    `(allow file-write* ${subpaths(dirs)} (literal "/dev/null") (literal "/dev/dtracehelper") (regex #"^/dev/fd/"))`,
  ];
}

/** No signals to other processes, no fork, and exec of `binaries` only. */
function processRules(binaries: string[]): string[] {
  const literals = [...new Set(binaries)].map((file) => `(literal ${str(file)})`).join(' ');
  return [
    '(deny signal)',
    '(allow signal (target self))',
    '(deny process-fork)',
    '(deny process-exec*)',
    `(allow process-exec* ${literals})`,
  ];
}

/**
 * Under `/Users` (home directories, and the repository in development) only `dirs` are readable;
 * metadata stays readable so path resolution works. System locations outside `/Users` stay
 * readable for frameworks and the runtime.
 */
function homeReadsOnly(dirs: string[]): string[] {
  return [
    '(deny file-read* (subpath "/Users"))',
    `(allow file-read* ${subpaths(dirs)})`,
    '(allow file-read-metadata (subpath "/Users"))',
  ];
}

/**
 * Outbound internet only: loopback (this service, dev servers, the host's own addresses), unix
 * sockets other than DNS, and listening are denied. Port filters cannot be combined with the
 * loopback exclusion (X2 E1b left 127.0.0.1:443 reachable), so no port is pinned.
 */
function internetOnly(): string[] {
  return [
    '(deny network*)',
    '(allow network-outbound (remote ip "*:*"))',
    '(deny network-outbound (remote ip "localhost:*"))',
    // DNS goes through mDNSResponder's unix socket.
    '(allow network-outbound (literal "/private/var/run/mDNSResponder"))',
    '(allow system-socket)',
  ];
}

/**
 * A sandboxed runtime's network: `denied` for plugin runtimes, which reach hosts only through the
 * service's `net.fetch` (D15); `internet` for the legacy app backends, and for an app plugin while
 * its current revision declares `net.fetch` for any host and the user's grant for it stands (C39).
 */
export type RuntimeNetwork = 'denied' | 'internet';

export interface BackendProfileOptions {
  versionDir: string;
  runtimeDir: string;
  dataDir: string;
  node: NodeBinary;
  network: RuntimeNetwork;
}

/**
 * A sandboxed runtime: no network at all (the IPC channel the parent opened keeps working), or
 * outbound internet without loopback (this service, dev servers), unix sockets or listening;
 * writes go only to the data directory.
 */
export function backendProfile(options: BackendProfileOptions): string {
  return [
    '(version 1)',
    '(allow default)',
    ...(options.network === 'denied' ? ['(deny network*)'] : internetOnly()),
    ...writesOnly([options.dataDir]),
    ...processRules([options.node.path, options.node.realPath]),
    ...homeReadsOnly([
      options.versionDir,
      options.runtimeDir,
      options.dataDir,
      options.node.prefix,
      path.dirname(options.node.realPath),
    ]),
    '',
  ].join('\n');
}

export interface BuilderProfileOptions {
  stagingDir: string;
  outDir: string;
  readRoots: string[];
  node: NodeBinary;
}

/** The builder: no network at all; reads the app and the toolchain; writes only the output. */
export function builderProfile(options: BuilderProfileOptions): string {
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    ...writesOnly([options.outDir]),
    ...processRules([options.node.path, options.node.realPath]),
    ...homeReadsOnly([
      options.stagingDir,
      options.outDir,
      ...options.readRoots,
      options.node.prefix,
      path.dirname(options.node.realPath),
    ]),
    '',
  ].join('\n');
}

export interface TscProfileOptions {
  projectDir: string;
  readRoots: string[];
  tsc: string;
}

export interface InstallerProfileOptions {
  /** npm's working directory: the resolve directory or the tree being installed. */
  cwd: string;
  /** npm's cache, shared by every install. */
  npmCache: string;
  /** `HOME` and `TMPDIR` of the run. */
  tmp: string;
  /** The empty user and global npmrc files. */
  configDir: string;
  /** The npm package npm runs from. */
  npmDir: string;
  node: NodeBinary;
}

/**
 * npm resolving or installing an app's declared packages: outbound internet for the registry,
 * as the backend has, writes only to its directory, its cache and its temporary directory, and
 * exec of Node only (scripts never run, so npm needs no fork).
 */
export function installerProfile(options: InstallerProfileOptions): string {
  const writable = [options.cwd, options.npmCache, options.tmp];
  return [
    '(version 1)',
    '(allow default)',
    ...internetOnly(),
    ...writesOnly(writable),
    ...processRules([options.node.path, options.node.realPath]),
    ...homeReadsOnly([
      ...writable,
      options.configDir,
      options.npmDir,
      options.node.prefix,
      path.dirname(options.node.realPath),
    ]),
    '',
  ].join('\n');
}

/** `tsc --noEmit`: a native binary outside Node's permission model, so Seatbelt is its only fence. */
export function tscProfile(options: TscProfileOptions): string {
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    ...writesOnly([]),
    ...processRules([options.tsc]),
    ...homeReadsOnly([options.projectDir, ...options.readRoots]),
    '',
  ].join('\n');
}

/** Writes a profile into `dir` (created if needed) and returns its real path. */
export function writeProfile(dir: string, name: string, profile: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(realpath(dir), name);
  fs.writeFileSync(file, profile, { mode: 0o600 });
  return file;
}
