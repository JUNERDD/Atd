import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import * as tar from 'tar';
import {
  parse,
  PluginDetailSchema,
  PluginInstallPreviewSchema,
  PluginPrerequisitesCheckResponseSchema,
  type PluginInstallPreview,
} from '@atd/agent-contracts';
import { __setBundledNpxPathForTests } from '../dist/mcp/bundled-npx.js';
import { canAutoEnablePreview } from '../dist/plugins/fast-path.js';
import { PluginHost } from '../dist/plugins/host.js';
import { changesPlugins } from '../dist/plugins/interaction-routes.js';
import { checkPluginPrerequisites } from '../dist/plugins/prerequisites.js';
import { client } from './launch-helpers.ts';
import { installMemoryKeyring } from './memory-keyring.ts';
import { startTestService } from './service-harness.ts';

installMemoryKeyring();

const temporary: string[] = [];
const catalogTarballs = new Map<string, Buffer>();
let catalogEntries: Record<string, unknown>[] = [];
let closeCatalogServer: () => Promise<void>;
let harness: Awaited<ReturnType<typeof startTestService>>;
let api: ReturnType<typeof client>;
let prevCatalogUrl: string | undefined;

async function packCatalogBundle(slug: string, files: Record<string, string>) {
  const dir = await mkdtemp(path.join(tmpdir(), `fast-pack-${slug}-`));
  temporary.push(dir);
  const pkgRoot = path.join(dir, 'package');
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(pkgRoot, rel);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
  const tgzFile = path.join(dir, `${slug}.tgz`);
  await tar.create({ gzip: true, cwd: dir, file: tgzFile }, ['package']);
  const bytes = await readFile(tgzFile);
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  const tarball = `/plugins/packages/${slug}-0123456789abcdef.tgz`;
  catalogTarballs.set(tarball, bytes);
  return { id: slug, version: '1.0.0', tarball, integrity };
}

before(async () => {
  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/plugins/catalog.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ version: 1, plugins: catalogEntries }));
      return;
    }
    const tgz = catalogTarballs.get(url);
    if (tgz) {
      res.writeHead(200, { 'content-type': 'application/gzip' });
      res.end(tgz);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  closeCatalogServer = () => new Promise<void>((resolve) => server.close(() => resolve()));

  catalogEntries = [
    await packCatalogBundle('linear', {
      'plugin.json': JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'linear',
        version: '1.0.0',
        description: 'Linear official remote MCP',
      }),
      'mcp.json': JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
        mcpServers: { linear: { type: 'streamable-http', url: 'https://mcp.linear.app/mcp' } },
      }),
    }),
    await packCatalogBundle('local-stdio', {
      'plugin.json': JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'local-stdio',
        version: '1.0.0',
        description: 'Local stdio server',
      }),
      'mcp.json': JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
        mcpServers: { cli: { type: 'stdio', command: 'npx', args: ['-y', 'demo-mcp'] } },
      }),
    }),
  ];

  prevCatalogUrl = process.env.ATD_PLUGIN_CATALOG_URL;
  process.env.ATD_PLUGIN_CATALOG_URL = `http://127.0.0.1:${port}/plugins/catalog.json`;
  harness = await startTestService();
  api = client(harness);
});

after(async () => {
  __setBundledNpxPathForTests(undefined);
  if (prevCatalogUrl === undefined) delete process.env.ATD_PLUGIN_CATALOG_URL;
  else process.env.ATD_PLUGIN_CATALOG_URL = prevCatalogUrl;
  await harness.stop();
  await closeCatalogServer();
  for (const dir of temporary) await rm(dir, { recursive: true, force: true });
});

function basePreview(): PluginInstallPreview {
  const hash = 'a'.repeat(64);
  const emptyDiff = {
    capabilities: { added: [], removed: [] },
    hosts: { added: [], removed: [] },
    hooks: { added: [], removed: [] },
    executables: { added: [], removed: [] },
    kinds: { added: [], removed: [] },
  };
  return {
    previewId: 'prev-1',
    expiresAt: '2099-01-01T00:00:00.000Z',
    source: { kind: 'catalog', id: 'linear' },
    resolved: { version: '1.0.0', integrity: 'sha512-abc' },
    revision: 'b'.repeat(32),
    plugin: {
      format: 'agent-plugins',
      manifest: { name: 'linear', version: '1.0.0', description: 'Linear' },
      components: [
        {
          kind: 'mcp',
          name: 'linear',
          source: 'mcp.json',
          transport: {
            type: 'http',
            protocol: 'streamable-http',
            url: 'https://mcp.linear.app/mcp',
            headers: {},
          },
        },
      ],
      userConfig: [],
      diagnostics: [],
      atd: {
        engines: { atd: '^1.1.0' },
        permissions: { capabilities: [], hooks: [] },
        locales: {},
      },
    },
    fingerprint: { permissionsHash: hash, executables: [], content: {} },
    review: {
      stdio: [],
      urls: [{ name: 'linear', url: 'https://mcp.linear.app/mcp' }],
      scripts: [],
      capabilities: [],
      hooks: [],
      netHosts: [],
      anyHost: false,
      executables: [],
    },
    permissions: { hash, diff: emptyDiff, needsReview: false },
    engine: { required: '^1.1.0', compatible: true },
  };
}

test('canAutoEnablePreview enforces all 5 zero-permission L1 catalog invariants', () => {
  const valid = basePreview();
  assert.equal(canAutoEnablePreview(valid), true);
  const { atd: _atd, ...pluginWithoutAtd } = valid.plugin;
  const { engine: _engine, ...previewWithoutEngine } = valid;
  assert.equal(canAutoEnablePreview({ ...previewWithoutEngine, plugin: pluginWithoutAtd }), true);
  assert.equal(
    canAutoEnablePreview({ ...valid, source: { kind: 'local', path: '/tmp/linear' } }),
    false,
  );
  assert.equal(
    canAutoEnablePreview({ ...valid, engine: { required: '^2.0.0', compatible: false } }),
    false,
  );
  assert.equal(
    canAutoEnablePreview({
      ...valid,
      plugin: {
        ...valid.plugin,
        atd: {
          ...valid.plugin.atd!,
          runtime: { entry: 'runtime/index.mjs', activation: [], resident: false },
        },
      },
    }),
    false,
  );
  assert.equal(
    canAutoEnablePreview({
      ...valid,
      plugin: {
        ...valid.plugin,
        atd: {
          ...valid.plugin.atd!,
          permissions: {
            capabilities: [{ op: 'selection.read', purpose: 'Read selection' }],
            hooks: [],
          },
        },
      },
    }),
    false,
  );
  assert.equal(
    canAutoEnablePreview({
      ...valid,
      plugin: {
        ...valid.plugin,
        atd: {
          ...valid.plugin.atd!,
          permissions: {
            capabilities: [],
            hooks: [{ event: 'tool.before', mode: 'observe', priority: 0, volatile: false }],
          },
        },
      },
    }),
    false,
  );
  assert.equal(
    canAutoEnablePreview({
      ...valid,
      plugin: {
        ...valid.plugin,
        components: [
          {
            kind: 'mcp',
            name: 'cli',
            source: 'mcp.json',
            transport: { type: 'stdio', command: 'npx', args: ['-y', 'pkg'], env: {} },
          },
        ],
      },
    }),
    false,
  );
});

test('POST /v1/plugins/install auto-enables eligible catalog L1 previews, rejects ineligible ones, and reserves "catalog"', async () => {
  const reservedDir = await mkdtemp(path.join(tmpdir(), 'reserved-catalog-'));
  temporary.push(reservedDir);
  await writeFile(
    path.join(reservedDir, 'plugin.json'),
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: 'catalog',
      version: '1.0.0',
      description: 'Collision attempt',
    }),
  );
  const badPreview = await api.send('/v1/plugins/preview', 'POST', {
    source: { kind: 'local', path: reservedDir },
  });
  assert.equal(badPreview.status, 400);
  const host = await PluginHost.for(harness.config.paths.root);
  await assert.rejects(
    host.publishAgentPlugin({ dir: reservedDir, taskId: 'task-1' }),
    /reserved plugin id/,
  );

  const stdioPrev = parse(
    PluginInstallPreviewSchema,
    (
      await api.send('/v1/plugins/preview', 'POST', {
        source: { kind: 'catalog', id: 'local-stdio' },
      })
    ).json,
  );
  const rejectedInstall = await api.send('/v1/plugins/install', 'POST', {
    previewId: stdioPrev.previewId,
    enable: true,
  });
  assert.equal(rejectedInstall.status, 400);
  assert.equal((await api.send('/v1/plugins/local-stdio', 'GET')).status, 404);

  const linearPrev = parse(
    PluginInstallPreviewSchema,
    (await api.send('/v1/plugins/preview', 'POST', { source: { kind: 'catalog', id: 'linear' } }))
      .json,
  );
  const installedRes = await api.send('/v1/plugins/install', 'POST', {
    previewId: linearPrev.previewId,
    enable: true,
  });
  assert.equal(installedRes.status, 200, installedRes.text);
  const detail = parse(PluginDetailSchema, installedRes.json);
  assert.equal(detail.plugin.id, 'linear');
  assert.equal(detail.plugin.enabled, true);
});

test('POST /v1/plugins/prerequisites/check probes PATH and bundled npx without triggering changesPlugins', async () => {
  assert.equal(changesPlugins('POST', '/v1/plugins/prerequisites/check'), false);

  const binDir = await mkdtemp(path.join(tmpdir(), 'prereq-bin-'));
  temporary.push(binDir);
  const uvxPath = path.join(binDir, 'uvx');
  await writeFile(uvxPath, '#!/bin/sh\nexit 1\n');
  await chmod(uvxPath, 0o755);

  const direct = await checkPluginPrerequisites(
    harness.config.paths.root,
    ['uvx', 'npx', 'missing-cli'],
    { PATH: binDir },
  );
  assert.deepEqual(direct.results, [
    { command: 'uvx', ready: true, via: 'path', resolvedPath: uvxPath },
    { command: 'npx', ready: true, via: 'bundled', resolvedPath: process.execPath },
    { command: 'missing-cli', ready: false, resolvedPath: null },
  ]);

  __setBundledNpxPathForTests(null);
  const noBundled = await checkPluginPrerequisites(harness.config.paths.root, ['npx'], {
    PATH: binDir,
  });
  __setBundledNpxPathForTests(undefined);
  assert.deepEqual(noBundled.results, [{ command: 'npx', ready: false, resolvedPath: null }]);

  const routeRes = await api.send('/v1/plugins/prerequisites/check', 'POST', {
    commands: ['npx', 'nonexistent-tool-xyz'],
  });
  assert.equal(routeRes.status, 200, routeRes.text);
  const parsed = parse(PluginPrerequisitesCheckResponseSchema, routeRes.json);
  assert.equal(parsed.results[0]?.ready, true);
  assert.equal(parsed.results[1]?.ready, false);
});
