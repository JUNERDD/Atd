import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export async function withIsolatedEnvironment(layout, callback) {
  const sysroot = process.env.SystemRoot;
  if (process.platform !== 'win32' || !sysroot || !path.isAbsolute(sysroot))
    throw new Error('Native artifact verification requires Windows.');
  const root = await mkdtemp(path.join(os.tmpdir(), 'atd-windows-verify-'));
  const local = path.join(root, 'Local');
  const roaming = path.join(root, 'Roaming');
  const data = path.join(local, 'AgentService');
  try {
    await Promise.all([data, roaming].map((dir) => mkdir(dir, { recursive: true })));
    const env = {
      SystemRoot: sysroot,
      SystemDrive: path.parse(sysroot).root.slice(0, -1),
      PATH: [path.join(sysroot, 'System32'), path.join(layout, 'resources', 'node')].join(
        path.delimiter,
      ),
      USERPROFILE: root,
      APPDATA: roaming,
      LOCALAPPDATA: local,
      TEMP: root,
      TMP: root,
      AI_AGENT_DATA_DIR: data,
      AI_ATD_HOME: path.join(root, 'atd'),
      AI_WINDOWS_SANDBOX_HELPER: path.join(layout, 'atd-sandbox-helper.exe'),
    };
    return await callback({ env, root });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

export function native(file, args, env, { exit = 0, input, encoding = 'utf8', cwd } = {}) {
  const run = spawnSync(file, args, {
    env,
    input,
    encoding,
    cwd,
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (run.error || run.status !== exit)
    throw new Error(
      `${path.basename(file)} ${args[0] ?? '(zero args)'}: expected exit ${exit}; got ${run.error?.message ?? run.signal ?? run.status}.\n${run.stderr?.toString().trim() ?? ''}`,
    );
  return run;
}

export function platformTool(name, env) {
  return path.join(env.SystemRoot, 'System32', name);
}

export function powershell(script, env, variables = {}) {
  return native(
    platformTool('WindowsPowerShell/v1.0/powershell.exe', env),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ${script}`,
    ],
    { ...env, ...variables },
  ).stdout.trim();
}

export async function sdkTool(tool) {
  for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!directory) continue;
    const file = path.resolve(directory.replace(/^"|"$/g, ''), tool);
    if ((await stat(file, { throwIfNoEntry: false }))?.isFile()) return file;
  }
  throw new Error(`The Windows SDK's ${tool} must be on PATH.`);
}
