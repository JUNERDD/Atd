import '../../../scripts/test-local-app-data.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { create, list } from 'tar';
import { createPluginInstaller } from '@atd/plugin-kit/node';
import { runtimeSpawnSpec } from '@atd/app-kit/node';
import { RuntimeProcess } from '../dist/plugins/runtime/process.js';

test(
  'a plugin installed from an npm tarball runs its hard-linked entry and dependency',
  {
    skip: !['darwin', 'win32'].includes(process.platform),
    timeout: 90_000,
  },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'atd-hardlink-'));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
    const dir = path.join(root, 'package');
    await mkdir(dir);
    const name = 'link-fixture';
    const manifest = {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name,
      version: '1.0.0',
      description: 'Hard link fixture',
      extensions: {
        'best.atd': { engines: { atd: '^1.0.0' }, runtime: { entry: 'entry.mjs' } },
      },
    };
    await writeFile(path.join(dir, 'plugin.json'), JSON.stringify(manifest));
    await writeFile(
      path.join(dir, 'entry-source'),
      "import { value } from './dependency.mjs'; export default { api: { echo: () => value } };",
    );
    await link(path.join(dir, 'entry-source'), path.join(dir, 'entry.mjs'));
    await writeFile(
      path.join(dir, 'dependency-source'),
      "export const value = 'from installed package';",
    );
    await link(path.join(dir, 'dependency-source'), path.join(dir, 'dependency.mjs'));
    const archive = path.join(root, 'fixture.tgz');
    await create({ gzip: true, cwd: root, file: archive }, ['package']);
    const linked: string[] = [];
    await list({
      file: archive,
      onReadEntry(entry) {
        if (entry.type === 'Link') linked.push(path.posix.basename(entry.path));
      },
    });
    assert.equal(linked.length, 2, 'The fixture must ship two tar hard-link entries.');
    const bytes = await readFile(archive);
    const registry = 'https://registry.test';
    const tarball = registry + '/fixture.tgz';
    const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
    const installer = createPluginInstaller({
      root: path.join(root, 'plugins'),
      hostApiVersion: '1.0.0',
      npmRegistry: registry,
      secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
      fetch: async (url) => {
        const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
        if (href === tarball) return new Response(new Uint8Array(bytes));
        assert.equal(href, registry + '/' + name);
        return Response.json({
          name,
          'dist-tags': { latest: '1.0.0' },
          versions: { '1.0.0': { dist: { tarball, integrity } } },
        });
      },
    });
    const preview = await installer.preview({ kind: 'npm', spec: name });
    const installed = await installer.install(preview.previewId);
    const versionDir = installer.revisionDir(installed.id, installed.revision);
    const runtime = installed.plugin.atd?.runtime;
    assert.ok(runtime);
    for (const name of ['entry.mjs', 'dependency.mjs'])
      assert.equal(
        (await stat(path.join(versionDir, name))).nlink,
        process.platform === 'win32' ? 1 : 2,
      );
    const spec = runtimeSpawnSpec({
      runtimeId: installed.id,
      versionDir,
      entry: runtime.entry,
      dataDir: await installer.dataDir(installed.id),
      profileDir: path.join(root, 'profiles'),
      tier: 'sandboxed',
      network: 'denied',
    });
    const child = new RuntimeProcess(
      spec,
      {
        capCall() {},
        cancelCap() {},
        subscribe() {},
        publish() {},
        widgetReload() {},
        log() {},
        exit() {},
        protocolError(message) {
          assert.fail(message);
        },
      },
      {
        label: name,
        unavailable: 'runtime_unavailable',
        failure: (_, message) => new Error(message),
      },
    );
    try {
      assert.deepEqual((await child.ready).api, ['echo']);
      const value = await child.call({ kind: 'api', name: 'echo' }, null, { timeoutMs: 10_000 });
      assert.equal(value, 'from installed package');
    } finally {
      await child.stop('service');
    }
  },
);
