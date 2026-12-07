import path from 'node:path';
import { SANDBOX_EXEC, writeProfile, type RuntimeNetwork } from './seatbelt.js';
import { windowsLaunch } from './sandbox-windows.js';
import type { WindowsRuntimePaths } from './windows-runtime-paths.js';

export interface LaunchSpec {
  command: string;
  cwd: string;
  args: string[];
  env: Record<string, string>;
  profilePath?: string;
  /** The helper writes its target PID to the first stderr line. */
  supervised?: boolean;
  cleanup?: () => Promise<void>;
}

interface LaunchOptions {
  cwd: string;
  workDir: string;
  profileName: string;
  seatbelt: () => string;
  readRoots: readonly string[];
  writeRoots: readonly string[];
  network: RuntimeNetwork;
  executable: string;
  args: string[];
  env: Record<string, string>;
  trusted?: boolean;
  background?: boolean;
  /** Node module that opens the helper-owned inherited IPC endpoint before the program loads. */
  windowsIpcBootstrap?: string;
  windowsRuntime?: WindowsRuntimePaths;
}

const TASKPOLICY = '/usr/sbin/taskpolicy';

function inherited(keys: readonly string[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of keys) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export function toolEnvironment(env: Record<string, string>): Record<string, string> {
  return process.platform === 'win32' ? { ...inherited(['SystemRoot']), ...env } : env;
}

export function trustedEnvironment(): Record<string, string> {
  return inherited(
    process.platform === 'win32'
      ? [
          'SystemRoot',
          'ComSpec',
          'USERPROFILE',
          'APPDATA',
          'LOCALAPPDATA',
          'TEMP',
          'TMP',
          'PATHEXT',
          'Path',
        ]
      : ['PATH', 'HOME', 'TMPDIR'],
  );
}

export function installerEnvironment(home: string): Record<string, string> {
  if (process.platform !== 'win32')
    return { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: home, LANG: 'en_US.UTF-8' };
  return toolEnvironment({
    USERPROFILE: home,
    TEMP: home,
    TMP: home,
    LANG: 'en_US.UTF-8',
  });
}

/** Launch configuration shared by the builder, compiler, installer, runtime, and startup probe. */
export function isolatedLaunch(options: LaunchOptions): LaunchSpec {
  const { executable, env, network, readRoots, writeRoots } = options;
  if (process.platform === 'win32') {
    const argv = [
      executable,
      ...(options.windowsIpcBootstrap ? [options.windowsIpcBootstrap] : []),
      ...options.args,
    ];
    return windowsLaunch({
      cwd: options.cwd,
      readRoots,
      writeRoots,
      network,
      argv,
      env: toolEnvironment(env),
      ...(options.trusted ? { trusted: true } : {}),
      lowPriority: options.background ?? false,
      ...(options.windowsRuntime ? { runtime: options.windowsRuntime } : {}),
    });
  }

  if (process.platform !== 'darwin')
    throw new Error('The app sandbox is unavailable on this platform.');
  const profilePath = options.trusted
    ? undefined
    : writeProfile(options.workDir, options.profileName, options.seatbelt());
  const command = profilePath === undefined ? executable : SANDBOX_EXEC;
  const args =
    profilePath === undefined ? options.args : ['-f', profilePath, executable, ...options.args];
  return {
    ...(options.background
      ? { command: TASKPOLICY, args: ['-c', 'background', command, ...args] }
      : { command, args }),
    cwd: options.cwd,
    env,
    ...(profilePath === undefined ? {} : { profilePath }),
  };
}

/** Paths Node may use for scratch files while Windows limits writes to the same directory. */
export function writableTemp(dir: string): Record<string, string> {
  if (process.platform !== 'win32') return {};
  const absolute = path.resolve(dir);
  return { TEMP: absolute, TMP: absolute };
}
