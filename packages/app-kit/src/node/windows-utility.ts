import { spawnSandboxChild } from './child.js';
import { trustedEnvironment } from './sandbox.js';
import { windowsLaunch } from './sandbox-windows.js';

/** A host diagnostic tool runs with ordinary user permissions, in a disposable process-tree Job. */
export function spawnWindowsUtilityJob(executable: string, args: readonly string[], cwd: string) {
  if (process.platform !== 'win32') throw new Error('A Windows utility Job requires Windows.');
  return spawnSandboxChild(
    windowsLaunch({
      cwd,
      argv: [executable, ...args],
      trusted: true,
      network: 'internet',
      readRoots: [],
      writeRoots: [],
      env: trustedEnvironment(),
      lowPriority: false,
    }),
  );
}
