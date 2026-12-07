#!/usr/bin/env node
/**
 * Runs a command only on the named `process.platform`, skipping it on other platforms.
 *
 * Usage: node scripts/on-platform.mjs <darwin|win32|linux> <command> [args...]
 */
import { spawnSync } from 'node:child_process';

const PLATFORMS = new Set(['darwin', 'win32', 'linux']);
const [platform, command, ...args] = process.argv.slice(2);
if (!PLATFORMS.has(platform) || !command) {
  console.error('Usage: node scripts/on-platform.mjs <darwin|win32|linux> <command> [args...]');
  process.exit(1);
}
if (process.platform !== platform) {
  console.log(
    `Skipping ${platform}-only checks on ${process.platform}: ${[command, ...args].join(' ')}`,
  );
  process.exit(0);
}

const windows = process.platform === 'win32';
// pnpm supplies the underlying executable or JS entrypoint even when PATH contains only a .cmd shim.
const executable =
  command === 'node'
    ? process.execPath
    : windows && command === 'pnpm'
      ? process.env.npm_execpath || 'pnpm.exe'
      : command;
const isJavaScript = windows && /\.[cm]?js$/i.test(executable);
const result = spawnSync(
  isJavaScript ? process.execPath : executable,
  isJavaScript ? [executable, ...args] : args,
  {
    stdio: 'inherit',
    ...(windows ? { windowsHide: true } : {}),
  },
);
if (result.error) throw result.error;
process.exit(result.status ?? 1);
