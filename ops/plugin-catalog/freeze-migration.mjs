import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { loadPlugins } from '../../apps/website/plugins-load.ts';

const project = fileURLToPath(new URL('../../', import.meta.url));
const run = promisify(execFile);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const { values } = parseArgs({ options: { output: { type: 'string' } } });
assert(values.output, 'Pass --output with a new migration directory.');
const out = path.resolve(values.output);
const git = async (...args) => (await run('git', args, { cwd: project })).stdout.trim();

assert.equal(
  await git('status', '--porcelain', '--', 'apps/website', 'packages/ui/src/assets/brands'),
  '',
  'Commit all catalog source changes before freezing the migration.',
);
const commit = await git('rev-parse', 'HEAD');
const catalogSource = path.join(project, 'apps/website');
const { catalog, tarballs } = await loadPlugins(catalogSource, () => {});
assert.equal(catalog.plugins.length, 338);
assert.equal(tarballs.size, catalog.plugins.length);
const entries = [...catalog.plugins].sort(
  (a, b) => a.layer - b.layer || a.id.localeCompare(b.id, 'en'),
);
assert.equal(new Set(entries.map(({ id }) => id)).size, entries.length);
for (const entry of entries) {
  const tarball = tarballs.get(entry.tarball);
  assert(tarball);
  assert.equal(entry.bytes, tarball.data.length);
  assert.equal(
    entry.integrity,
    `sha512-${createHash('sha512').update(tarball.data).digest('base64')}`,
  );
  assert.equal(
    entry.tarball,
    `/plugins/packages/${entry.id}-${sha256(tarball.data).slice(0, 16)}.tgz`,
  );
}

await mkdir(out);
const batchSize = 60;
const batches = [];
for (let cursor = 0; cursor < entries.length; cursor += batchSize) {
  const number = batches.length + 1;
  const added = entries.slice(cursor, cursor + batchSize);
  const active = catalog.plugins.filter(({ id }) =>
    entries.slice(0, cursor + added.length).some((entry) => entry.id === id),
  );
  const folder = path.join(out, `batch-${number}`);
  await mkdir(path.join(folder, 'plugins', 'packages'), { recursive: true });
  await writeFile(path.join(folder, 'catalog.json'), json({ ...catalog, plugins: active }));
  for (const entry of active) {
    const tarball = tarballs.get(entry.tarball);
    await writeFile(path.join(folder, entry.tarball.slice(1)), tarball.data);
  }
  const asset = `batch-${number}.tar.gz`;
  const file = path.join(out, asset);
  const files = active.map((entry) => entry.tarball.slice(1)).sort();
  await run('tar', ['-czf', file, 'catalog.json', ...files], {
    cwd: folder,
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  const bytes = await readFile(file);
  batches.push({
    number,
    count: active.length,
    asset,
    bytes: bytes.length,
    sha256: sha256(bytes),
    added: added.map(({ id }) => id),
  });
}
await writeFile(
  path.join(out, 'migration.json'),
  json({ source: { repository: 'JUNERDD/Atd', commit }, batches }),
);
console.log(`Frozen ${entries.length} catalog entries in ${batches.length} cumulative batches.`);
