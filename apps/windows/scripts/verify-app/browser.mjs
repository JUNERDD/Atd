import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFile, copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import path from 'node:path';
import { verifyAddons as verifyArchives } from '../../../../scripts/packaging/verify-app/addon-checks.mjs';
import { PACK_ADDONS_LOCK } from '../../../../scripts/packaging/verify-app/pack-layout.mjs';
import { filesIn, hashFile, nodePath, servicePath } from './paths.mjs';
import { native } from './native.mjs';

const document = 'f397998e-1400-453c-8bf9-9acd4f6fbeda';
const refused = {
  id: 1,
  error: { code: -32000, message: 'The selected page could not be captured.' },
};

/**
 * The extracted worker uses its bundled Playwright WebSocket transport in windows-selected
 * mode. The peer is a one-use synthetic loopback server, with no local browser or profile.
 */
async function selectedRoundTrip({ root, node, env, request, reply }) {
  const entry = path.join(root, 'worker.mjs');
  const require = createRequire(entry);
  const fromPlaywright = createRequire(require.resolve('playwright-core/package.json'));
  const { wsServer } = fromPlaywright('./lib/utilsBundle.js');
  const route = `/devtools/browser/${randomBytes(32).toString('hex')}`;
  const server = new wsServer({ host: '127.0.0.1', port: 0, path: route, maxPayload: 256 });
  await once(server, 'listening');
  let received;
  server.on('connection', (peer) => {
    peer.on('error', () => {});
    peer.once('message', (message, binary) => {
      if (binary) return peer.terminate();
      received = message.toString('utf8');
      peer.send(JSON.stringify(reply));
    });
  });
  const child = spawn(node, [entry], {
    cwd: root,
    env: {
      ...env,
      ATD_BROWSER_CHANNEL: 'windows-selected',
      ATD_CDP_WS: `ws://127.0.0.1:${server.address().port}${route}`,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdin.on('error', () => {});
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const timeout = setTimeout(() => child.kill(), 12_000);
  try {
    const command = request();
    child.stdin.write(`${JSON.stringify(command)}\n`);
    const [code, signal] = await once(child, 'close');
    assert.equal(
      code,
      0,
      `The bundled Windows browser worker exited ${signal ?? code}: ${stderr.trim()}`,
    );
    assert.deepEqual(JSON.parse(received), command);
    assert.deepEqual(JSON.parse(stdout), reply);
  } finally {
    clearTimeout(timeout);
    child.stdin.destroy();
    for (const peer of server.clients) peer.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}

export async function checkSelectedWorker(options) {
  const capture = () => ({ id: 1, method: 'Page.captureScreenshot', params: {} });
  const scroll = () => ({
    id: 1,
    method: 'Atd.scrollSelected',
    params: { direction: 'down', document, deadline: Date.now() + 4900 },
  });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
  await selectedRoundTrip({
    ...options,
    request: capture,
    reply: { id: 1, result: { data: jpeg, document } },
  });
  await selectedRoundTrip({
    ...options,
    request: scroll,
    reply: { id: 1, result: { scroll: 'moved' } },
  });
  await selectedRoundTrip({ ...options, request: capture, reply: refused });
  console.log('Bundled windows-selected worker passed capture, scroll and refusal (3/3).');
}

async function verifyShellAttestation({ root, manifest, node, artifact, env, layout, temporary }) {
  const shell = path.join(layout, 'Atd.exe');
  const manifestPath = path.join(root, 'addon.json');
  const binary = await readFile(shell);
  for (const file of [node, manifestPath]) {
    const pin = await hashFile(file);
    if (!binary.includes(Buffer.from(pin)))
      throw new Error(`Atd.exe does not pin the final SHA-256 for ${path.basename(file)}.`);
  }
  const args = ['--verify-browser-addon', root, manifest.version, artifact.sha256];
  native(shell, args, env);

  const original = await readFile(manifestPath);
  const backup = path.join(root, '.atd-original-manifest');
  await rename(manifestPath, backup);
  try {
    const missing = native(shell, args, env, { exit: 1 });
    assert.match(missing.stderr, /manifest is unavailable/);
    await writeFile(manifestPath, Buffer.concat([original, Buffer.from(' ')]), { flag: 'wx' });
    const changed = native(shell, args, env, { exit: 1 });
    assert.match(changed.stderr, /manifest did not match/);
  } finally {
    await rename(backup, manifestPath);
  }

  const copy = path.join(temporary, 'without-node', 'Atd.exe');
  await mkdir(path.dirname(copy));
  await copyFile(shell, copy);
  const missingNode = native(copy, args, env, { exit: 1 });
  assert.match(missingNode.stderr, /Node executable is unavailable/);
  const copiedNode = path.join(path.dirname(copy), nodePath);
  await mkdir(path.dirname(copiedNode), { recursive: true });
  await copyFile(node, copiedNode);
  await appendFile(copiedNode, 'changed');
  const changedNode = native(copy, args, env, { exit: 1 });
  assert.match(changedNode.stderr, /Node executable failed its build content check/);
  console.log(
    'Release shell attestation passed with valid input and rejected missing and changed Node and manifest files (5/5).',
  );
}

export async function verifyWindowsAddons({
  layout,
  addonsDir,
  arch,
  env,
  temporary,
  assertReleaseShell,
}) {
  await filesIn(layout, () => false);
  const lock = path.join(layout, servicePath, PACK_ADDONS_LOCK);
  const published = path.join(addonsDir, `addons-win32-${arch}.lock.json`);
  if ((await hashFile(lock)) !== (await hashFile(published)))
    throw new Error('The published lock differs from the service pack lock.');
  await verifyArchives({
    node: path.join(layout, nodePath),
    lock,
    dir: addonsDir,
    arch,
    platform: 'win32',
    env,
    prepareBrowser: async (options) => {
      const foreign = await filesIn(options.root, (name) => /\.(exe|dll|node)$/i.test(name));
      if (foreign.length > 0)
        throw new Error(`The browser add-on contains PE code: ${foreign.join(', ')}`);
      if (assertReleaseShell) await verifyShellAttestation({ ...options, layout, temporary });
    },
    checkAdditionalBrowser: checkSelectedWorker,
  });
}
