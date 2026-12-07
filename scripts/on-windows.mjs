#!/usr/bin/env node
/** Runs a Windows-only check from a workspace package script. */
import { spawnSync } from 'node:child_process';

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('Usage: node scripts/on-windows.mjs <command> [args...]');
  process.exit(1);
}
if (process.platform !== 'win32') {
  console.log(
    `Skipping Windows-only checks on ${process.platform}: ${[command, ...args].join(' ')}`,
  );
  process.exit(0);
}

// pnpm supplies the underlying executable or JS entrypoint even when PATH contains only a .cmd shim.
const executable = command === 'pnpm' ? process.env.npm_execpath || 'pnpm.exe' : command;
const isJavaScript = /\.[cm]?js$/i.test(executable);
const result = spawnSync(
  isJavaScript ? process.execPath : executable,
  isJavaScript ? [executable, ...args] : args,
  {
    stdio: 'inherit',
    windowsHide: true,
  },
);
if (result.error) throw result.error;
process.exit(result.status ?? 1);
