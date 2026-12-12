import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const project = fileURLToPath(new URL('../../', import.meta.url));
const bucket = 'atd-plugin-catalog-pilot';
const base = 'https://plugins-pilot.atd.best/';
const last = 'metadata/timestamp.json';
const run = promisify(execFile);

async function put(directory, name) {
  const cache = name === last ? 'no-store' : 'public, max-age=31536000, immutable';
  const type = name.endsWith('.tgz') ? 'application/gzip' : 'application/json';
  await run(
    'pnpm',
    [
      '--filter',
      '@atd/website',
      'exec',
      'wrangler',
      'r2',
      'object',
      'put',
      `${bucket}/${name}`,
      '--remote',
      '--file',
      path.join(directory, name),
      '--content-type',
      type,
      '--cache-control',
      cache,
      '--storage-class',
      'Standard',
    ],
    { cwd: project },
  );
}

async function publicRead(name) {
  const url = new URL(name, base);
  url.searchParams.set('verify', crypto.randomUUID());
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return null;
  assert.equal(response.status, 200, `Unexpected status for ${name}`);
  return Buffer.from(await response.arrayBuffer());
}

/** One pilot publisher at a time. Publish timestamp only after all referenced bytes are reachable. */
async function publish(directory) {
  const files = await readdir(directory, { recursive: true, withFileTypes: true });
  const names = files
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)));
  assert(names.includes(last), 'The snapshot has no TUF timestamp.');
  assert(
    names.every((name) => /^(?:metadata|targets)\/[a-zA-Z0-9./-]+$/.test(name)),
    'The pilot publisher accepts only metadata and target files.',
  );
  const timestamp = await readFile(path.join(directory, last));
  const version = JSON.parse(timestamp).signed.version;
  const prior = await publicRead(last);
  if (prior?.equals(timestamp)) return;
  assert.equal(
    version,
    prior ? JSON.parse(prior).signed.version + 1 : 1,
    'Unexpected remote timestamp version.',
  );
  await Promise.all(
    names
      .filter((name) => name !== last)
      .map(async (name) => {
        const bytes = await readFile(path.join(directory, name));
        const existing = await publicRead(name);
        if (existing === null) await put(directory, name);
        assert((existing ?? (await publicRead(name)))?.equals(bytes), `Wrong bytes at ${name}`);
      }),
  );
  await put(directory, last);
  assert(
    (await publicRead(last))?.equals(timestamp),
    'The newly published timestamp does not match.',
  );
  console.log(`Published pilot snapshot ${version} to ${base}`);
}

const { values } = parseArgs({ options: { release: { type: 'string' } } });
assert(values.release, 'Pass --release with a verified pilot release directory.');
await publish(path.resolve(values.release));
