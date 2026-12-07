import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { locateWindowsSandboxHelper } from '../dist/node/sandbox-windows.js';

async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'atd-helper-location-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('Packaged Windows Node uses its colocated helper even when an override exists', async (t) => {
  const root = await fixture(t);
  const installed = path.join(root, 'app', 'atd-sandbox-helper.exe');
  const node = path.join(root, 'app', 'resources', 'node', 'node.exe');
  const alternate = path.join(root, 'alternate.exe');
  await mkdir(path.dirname(node), { recursive: true });
  for (const file of [installed, node, alternate]) await writeFile(file, '');
  assert.equal(locateWindowsSandboxHelper(node, root, alternate), installed);
  await rm(installed);
  assert.throws(() => locateWindowsSandboxHelper(node, root, alternate), /packaged.*missing/);
});

test('Only a verified checkout permits an explicit Windows helper override', async (t) => {
  const root = await fixture(t);
  const alternate = path.join(root, 'alternate.exe');
  const node = path.join(root, 'node.exe');
  await writeFile(alternate, '');
  assert.throws(
    () => locateWindowsSandboxHelper(node, root, alternate),
    /installation or checkout/,
  );
  const native = path.join(root, 'apps', 'windows', 'crates', 'ai-win-sandbox-helper');
  await mkdir(native, { recursive: true });
  await writeFile(path.join(root, 'pnpm-workspace.yaml'), '');
  await writeFile(path.join(native, 'Cargo.toml'), '');
  assert.equal(locateWindowsSandboxHelper(node, root, alternate), alternate);
  assert.throws(() => locateWindowsSandboxHelper(node, root, 'relative.exe'), /absolute/);
});
