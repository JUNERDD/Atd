import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { createPluginInstaller, SignedPluginCatalog } from '../../packages/plugin-kit/dist/node.js';
import { verifyServiceCatalog } from './service-pilot.mjs';
import { assembleApproved, git, prepareSubmission } from './submissions.mjs';

const project = fileURLToPath(new URL('../../', import.meta.url));
const signer = fileURLToPath(new URL('./sign.py', import.meta.url));
const run = promisify(execFile);
const firstParty = {
  id: 'safe-commands',
  repository: 'https://github.com/JUNERDD/atd-plugin-catalog-pilot',
  subdir: 'bundle',
  maintainer: 'Atd',
  license: 'MIT',
  category: 'safety',
  layer: 1,
  setupKind: 'instant',
  title: { en: 'Safe Commands', zh: '安全命令' },
  summary: { en: 'Review sensitive shell commands.', zh: '审阅敏感命令。' },
};
const thirdParty = {
  id: 'superpowers',
  repository: 'https://github.com/obra/superpowers',
  maintainer: 'Jesse Vincent',
  license: 'MIT',
  category: 'developer',
  layer: 1,
  setupKind: 'instant',
  title: { en: 'Superpowers', zh: 'Superpowers' },
  summary: {
    en: 'Software development skills by Jesse Vincent.',
    zh: 'Jesse Vincent 的软件开发技能。',
  },
};
const versions = [
  ['4.3.0', 'e16d611eee14ac4c3253b4bf4c55a98d905c2e64'],
  ['4.3.1', 'd2d6cf485286ca9af69b84557e4da4c1d83a58e0'],
];

async function firstPartyCommits(dir) {
  await mkdir(dir);
  await git(dir, 'init', '--quiet');
  await git(dir, 'config', 'user.name', 'Atd catalog pilot');
  await git(dir, 'config', 'user.email', 'pilot@example.invalid');
  await cp(
    path.join(project, 'apps/website/plugins/safe-commands/bundle'),
    path.join(dir, 'bundle'),
    { recursive: true },
  );
  await git(dir, 'add', 'bundle');
  await git(dir, 'commit', '--quiet', '-m', 'Submit Safe Commands 1.0.0');
  const baseline = await git(dir, 'rev-parse', 'HEAD');
  const file = path.join(dir, 'bundle/plugin.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.version = '1.0.1';
  await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
  await git(dir, 'add', 'bundle/plugin.json');
  await git(dir, 'commit', '--quiet', '-m', 'Submit Safe Commands 1.0.1');
  return [baseline, await git(dir, 'rev-parse', 'HEAD')];
}

async function serveRepository(getRepository) {
  async function respond(req, res) {
    const directory = getRepository();
    if (!directory) {
      res.writeHead(503).end();
      return;
    }
    const name = req.url?.slice(1) ?? '';
    if (!/^(?:metadata|targets)\/[a-zA-Z0-9./-]+$/.test(name) || name.split('/').includes('..')) {
      res.writeHead(404).end();
      return;
    }
    try {
      res.end(await readFile(path.join(directory, name)));
    } catch {
      res.writeHead(404).end();
    }
  }
  const server = createServer((req, res) => {
    void respond(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function verifyPilot(work, output) {
  const keys = path.join(work, 'keys');
  const candidateDir = (id, index) => path.join(work, 'candidate', id, String(index + 1));
  const localSource = path.join(work, 'first-party');
  const commits = await firstPartyCommits(localSource);
  const date = new Date().toISOString().slice(0, 10);
  const approvalSets = [];
  for (const [index, [version, commit]] of versions.entries()) {
    const previous = async (id) =>
      index
        ? JSON.parse(await readFile(path.join(candidateDir(id, index - 1), 'review.json'), 'utf8'))
        : undefined;
    const approved = await Promise.all([
      prepareSubmission(
        { ...firstParty, version: `1.0.${index}`, commit: commits[index], updated: date },
        candidateDir(firstParty.id, index),
        { localSource, previous: await previous(firstParty.id) },
      ),
      prepareSubmission(
        { ...thirdParty, version, commit, updated: date },
        candidateDir(thirdParty.id, index),
        { previous: await previous(thirdParty.id) },
      ),
    ]);
    for (const approval of approved) {
      const record = JSON.parse(
        await readFile(path.join(approval.directory, 'review.json'), 'utf8'),
      );
      assert.equal(record.entry.id, approval.id);
      assert.ok(record.review.executables);
      assert.equal(record.previousScope !== null, index > 0);
      console.log(
        `Reviewed ${approval.id}@${approval.version} (${record.diagnostics.length} diagnostics)`,
      );
    }
    approvalSets.push(approved);
  }

  const approvals = approvalSets[0];
  const invalidApproval = { ...approvals[0], reviewSha512: '0'.repeat(128) };
  await assert.rejects(
    assembleApproved([invalidApproval], path.join(work, 'unapproved'), date),
    /approved review changed/,
  );
  const uv = (...args) => run('uv', ['run', '--python', '3.12', signer, ...args]);
  await uv('init-pilot', keys);
  const releases = [];
  for (const [index, active] of [...approvalSets, [approvalSets[1][0]], []].entries()) {
    const release = path.join(work, 'releases', String(index + 1));
    await assembleApproved(active, path.join(release, 'targets'), date);
    await uv(
      'sign',
      keys,
      '--repo',
      release,
      '--version',
      String(index + 1),
      ...(index ? ['--previous', releases[index - 1]] : []),
    );
    releases.push(release);
  }
  if (output) {
    await mkdir(output);
    await cp(path.join(work, 'releases'), path.join(output, 'releases'), { recursive: true });
    await cp(path.join(keys, 'root.json'), path.join(output, 'root.json'));
    await cp(path.join(work, 'candidate'), path.join(output, 'reviews'), { recursive: true });
    await git(localSource, 'bundle', 'create', path.join(output, 'first-party.bundle'), 'HEAD');
  }

  let active = releases[0];
  let mirrored = active;
  const server = await serveRepository(() => active);
  const mirror = await serveRepository(() => mirrored);
  try {
    const root = path.join(work, 'installed');
    const trustedRoot = await readFile(path.join(keys, 'root.json'));
    const catalog = new SignedPluginCatalog({
      url: server.url,
      mirrorUrl: mirror.url,
      trustedRoot,
      cacheDir: path.join(work, 'client-metadata'),
    });
    const installer = createPluginInstaller({
      root,
      signedCatalog: catalog,
      hostApiVersion: '1.0.0',
      secrets: {
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
      },
    });
    const list = async () => JSON.parse((await catalog.readCatalog()).toString('utf8')).plugins;
    const preview = (id) => installer.preview({ kind: 'catalog', id });
    assert.deepEqual(
      (await list()).map(({ id }) => id),
      ['safe-commands', 'superpowers'],
    );
    for (const approval of approvals) {
      const record = JSON.parse(
        await readFile(path.join(approval.directory, 'review.json'), 'utf8'),
      );
      const item = await preview(approval.id);
      assert.equal(item.resolved.integrity, record.entry.integrity);
      const installed = await installer.install(item.previewId);
      assert.equal(installed.resolved.version, approval.version);
      assert.ok((await installer.readState()).disabled.includes(approval.id));
      await installer.setPluginEnabled(approval.id, true);
      console.log(`Installed ${approval.id}@${approval.version}`);
    }

    const superseded = await preview('safe-commands');
    active = null;
    mirrored = releases[1];
    await assert.rejects(installer.install(superseded.previewId), /changed.*new install preview/);
    for (const approval of approvalSets[1]) {
      const item = await installer.previewUpdate(approval.id);
      assert.equal(item.existing?.source.kind, 'catalog');
      const installed = await installer.install(item.previewId);
      assert.equal(installed.resolved.version, approval.version);
      console.log(`Updated ${approval.id}@${approval.version}`);
    }

    const pending = await preview('superpowers');
    active = releases[2];
    assert.deepEqual(
      (await list()).map(({ id }) => id),
      ['safe-commands'],
    );
    await assert.rejects(installer.install(pending.previewId), /was not found/);
    await assert.rejects(installer.previewUpdate('superpowers'), /was not found/);
    assert.equal((await installer.get('superpowers')).resolved.version, '4.3.1');
    console.log('Withdrew superpowers and blocked its pending preview and update');

    active = releases[3];
    assert.deepEqual(await list(), []);
    await assert.rejects(preview('safe-commands'), /was not found/);
    assert.equal((await installer.get('safe-commands')).resolved.version, '1.0.1');
    console.log('Withdrew safe-commands and preserved both installed copies');

    active = releases[1];
    await assert.rejects(list(), /version|rollback/i);
    active = releases[3];
    const cleanCatalog = new SignedPluginCatalog({
      url: server.url,
      trustedRoot,
      cacheDir: path.join(work, 'tamper-client'),
    });
    const file = (await readdir(path.join(active, 'targets'))).find((name) =>
      name.endsWith('.catalog.json'),
    );
    const indexFile = path.join(active, 'targets', file);
    const signedIndex = await readFile(indexFile);
    try {
      const tampered = Buffer.from(signedIndex);
      tampered[0] ^= 1;
      await writeFile(indexFile, tampered);
      await assert.rejects(cleanCatalog.readCatalog(), /hash|verification/i);
    } finally {
      await writeFile(indexFile, signedIndex);
    }
    console.log(
      'Verified mirror failover and rejected altered catalog bytes and replayed metadata',
    );
    await verifyServiceCatalog({
      rootFile: path.join(keys, 'root.json'),
      url: server.url,
      mirrorUrl: mirror.url,
      setRelease(index) {
        active = releases[index];
        mirrored = active;
      },
      versions,
    });
  } finally {
    await mirror.close();
    await server.close();
  }
}

const { values } = parseArgs({ options: { output: { type: 'string' } } });
const work = await mkdtemp(path.join(tmpdir(), 'atd-signed-catalog-pilot-'));
try {
  await verifyPilot(work, values.output && path.resolve(values.output));
} finally {
  await rm(work, { recursive: true, force: true });
}
