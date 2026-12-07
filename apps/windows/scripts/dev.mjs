import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { build, root } from './build.mjs';
import { serviceDataOverride } from './dev-profile.mjs';

if (process.platform !== 'win32')
  throw new Error('The native Windows development host requires Windows.');
const sessionRoot = path.join(root, 'target', 'windows-app', 'sessions');
await mkdir(sessionRoot, { recursive: true });
const session = await mkdtemp(path.join(sessionRoot, 'host-'));
const controller = new AbortController();
let revision = 0;
let dirty = false;
let running;
let active;
let timer;

const origin = new URL(
  process.env.AI_RENDERER_DEV_ORIGIN || `http://127.0.0.1:${process.env.AI_RENDERER_PORT || 5181}`,
);
if (
  origin.protocol !== 'http:' ||
  !['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname) ||
  origin.pathname !== '/' ||
  origin.search ||
  origin.hash ||
  origin.username ||
  origin.password
) {
  throw new Error('The renderer development origin must be a loopback HTTP origin.');
}

async function waitForRenderer() {
  const signal = controller.signal;
  while (!signal.aborted && !dirty) {
    try {
      const res = await fetch(origin, {
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(1200)]),
      });
      await res.body?.cancel();
      if (res.ok) return;
    } catch {
      if (signal.aborted) return;
    }
    await delay(200, undefined, { signal });
  }
}

async function stopChild() {
  const child = active;
  active = undefined;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const stopped = once(child, 'close');
  child.kill();
  await stopped;
}

async function rebuild() {
  dirty = true;
  if (running) return running;
  running = (async () => {
    while (dirty && !controller.signal.aborted) {
      dirty = false;
      const output = path.join(session, String(++revision));
      try {
        await build({ output, signal: controller.signal });
        await waitForRenderer();
        if (dirty || controller.signal.aborted) continue;
        await stopChild();
        if (controller.signal.aborted) break;
        active = spawn(path.join(output, 'Atd.exe'), [], {
          cwd: root,
          env: {
            ...process.env,
            ...serviceDataOverride(root, process.env.AI_AGENT_DATA_DIR),
            AI_RENDERER_DEV_ORIGIN: origin.origin,
            AI_CHROME_EXTENSION_DIR: path.join(root, 'apps/chrome-extension/dist/dev'),
          },
          stdio: 'inherit',
        });
        active.on('error', (error) => console.error(error.message));
      } catch (error) {
        if (!controller.signal.aborted) console.error(error.message);
      }
    }
  })().finally(() => {
    running = undefined;
  });
  return running;
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    void rebuild();
  }, 180);
}

const directories = [
  'apps/windows/crates',
  'apps/windows/scripts',
  'apps/desktop/src/native-bridge',
  'packages/agent-contracts/src',
];
const files = [
  'Cargo.toml',
  'Cargo.lock',
  'apps/windows/package.json',
  'apps/macos/App/Localizable.xcstrings',
  'apps/desktop/scripts/export-bridge-schema.mjs',
  'apps/macos/scripts/task-activity-schema.mjs',
  'apps/macos/scripts/bridge-shell-modules.mjs',
  'apps/macos/scripts/widget-schema.mjs',
];
const watchers = [
  ...directories.map((entry) => watch(path.join(root, entry), { recursive: true }, schedule)),
  ...files.map((entry) => watch(path.join(root, entry), schedule)),
];
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  clearTimeout(timer);
  for (const watcher of watchers) watcher.close();
  controller.abort();
  await running;
  await stopChild();
  await rm(session, { recursive: true, force: true });
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.once(signal, () => {
    void close().catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    });
  });
await rebuild();
