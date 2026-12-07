#!/usr/bin/env node
/** Checks the portable Windows libraries on Linux, where the native file index does not build. */
import { spawnSync } from 'node:child_process';

if (process.platform === 'linux') {
  const result = spawnSync(
    'cargo',
    ['test', '--locked', '-p', 'ai-win-core', '-p', 'ai-win-driver-kit'],
    {
      stdio: 'inherit',
    },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
