#!/usr/bin/env node
import './dev-guard.mjs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareDevNativeCache } from './dev-native-cache.mjs';

const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--headless')) throw new Error('Usage: dev.mjs [--headless]');
const config = await prepareDevNativeCache();
const targets = ['@atd/agent-service#dev', '@atd/desktop#dev:renderer'];
const windows = process.platform === 'win32';
const dataDir = process.env.AI_AGENT_DATA_DIR?.trim();
if (!args.includes('--headless')) {
  if (process.platform === 'darwin') targets.push('@atd/macos#dev');
  if (windows) targets.push('@atd/windows#dev');
}

// Keep Turbo in its own group. On Unix, Turbo handles graceful shutdown. On Windows, keep
// the wrapper away from console input so this process can handle Ctrl-C and reap its tree.
const child = spawn(
  process.execPath,
  [
    fileURLToPath(new URL('../node_modules/turbo/bin/turbo', import.meta.url)),
    'watch',
    ...targets,
    `--root-turbo-json=${config}`,
    '--experimental-write-cache',
    '--output-logs=new-only',
    '--continue=dependencies-successful',
  ],
  {
    // Turbo runs the Windows shell and service in separate package directories.
    env:
      windows && dataDir
        ? { ...process.env, AI_AGENT_DATA_DIR: path.resolve(dataDir) }
        : process.env,
    stdio: windows ? ['ignore', 'inherit', 'inherit'] : 'inherit',
    detached: true,
    windowsHide: windows,
  },
);
let stopping = false;
let treeExit;
let stopError;
function stop() {
  if (stopping) return;
  stopping = true;
  if (!child.pid) return;
  if (windows) {
    const taskkill = process.env.SystemRoot
      ? path.join(process.env.SystemRoot, 'System32', 'taskkill.exe')
      : 'taskkill.exe';
    stopError = undefined;
    treeExit = new Promise((resolve) => {
      const killer = spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], {
        stdio: ['ignore', 'ignore', 'inherit'],
        windowsHide: true,
      });
      killer.once('error', (error) => {
        stopError = `Could not stop the Turbo process tree: ${error.message}`;
      });
      killer.once('close', (code) => {
        if (code !== 0 && child.exitCode === null && child.signalCode === null) {
          stopError ??= `Could not stop the Turbo process tree (taskkill exit ${code}).`;
          stopping = false;
        }
        if (stopError) console.error(stopError);
        resolve();
      });
    });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGINT');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop);
child.once('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.once('close', async (code) => {
  await treeExit;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(signal, stop);
  process.exitCode = stopError ? 1 : stopping && windows ? 0 : (code ?? (stopping ? 0 : 1));
});
