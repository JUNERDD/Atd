import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { build, root, run } from './build.mjs';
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

async function newestMtimeMs(entry) {
  const info = await stat(entry);
  if (!info.isDirectory()) return info.mtimeMs;
  const children = await readdir(entry, { withFileTypes: true });
  let newest = info.mtimeMs;
  for (const child of children) {
    const mtime = await newestMtimeMs(path.join(entry, child.name));
    if (mtime > newest) newest = mtime;
  }
  return newest;
}

async function ensureOverlayAssets(signal) {
  const desktop = path.join(root, 'apps', 'desktop');
  const inputs = [
    path.join(desktop, 'src', 'windows-surfaces'),
    path.join(desktop, 'windows-overlay.html'),
  ];
  const newestSource = Math.max(...(await Promise.all(inputs.map(newestMtimeMs))));
  const assets = ['surface.js', 'markdown.js'].map((file) =>
    path.join(desktop, 'dist-native', 'windows-surfaces', file),
  );
  const fresh = await Promise.all(
    assets.map((file) =>
      stat(file).then(
        (info) => info.isFile() && info.mtimeMs >= newestSource,
        () => false,
      ),
    ),
  );
  if (fresh.every(Boolean)) return;
  const require = createRequire(path.join(desktop, 'package.json'));
  const cli = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
  await run(process.execPath, [cli, 'build'], { cwd: desktop, signal });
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
        await ensureOverlayAssets(controller.signal);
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
  'apps/desktop/src/windows-surfaces',
  'packages/agent-contracts/src',
];
const files = [
  'Cargo.toml',
  'Cargo.lock',
  'apps/windows/package.json',
  'apps/macos/App/Localizable.xcstrings',
  'apps/windows/Localizable.xcstrings',
  'apps/desktop/windows-overlay.html',
  'apps/desktop/scripts/export-bridge-schema.mjs',
  'scripts/packaging/bridge/task-activity-schema.mjs',
  'scripts/packaging/bridge/bridge-shell-modules.mjs',
  'scripts/packaging/bridge/widget-schema.mjs',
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
