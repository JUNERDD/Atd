import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import * as tar from 'tar';
import {
  MarketplaceCatalogResponseSchema,
  parse,
  PluginInstallPreviewSchema,
} from '@atd/agent-contracts';
import { McpAuthority } from '../dist/mcp/authority.js';
import { readMarketplaceCatalog } from '../dist/plugins/catalog-cache.js';
import { deriveMarketplaceConnectionState } from '../dist/plugins/catalog-enrich.js';
import { PluginHost } from '../dist/plugins/host.js';
import { client } from './launch-helpers.ts';
import { installMemoryKeyring } from './memory-keyring.ts';
import { startTestService } from './service-harness.ts';

installMemoryKeyring();

const temporary: string[] = [];
const catalogTarballs = new Map<string, Buffer>();
let catalogServerUrl = '';
const catalogEtag = '"etag-v1"';
let catalogHits = 0;
let catalogStatus = 200;
let catalogEntries: Record<string, unknown>[] = [];
let closeCatalogServer: () => Promise<void>;
let harness: Awaited<ReturnType<typeof startTestService>>;
let api: ReturnType<typeof client>;
let prevCatalogUrl: string | undefined;

async function packEntry(slug: string, files: Record<string, string>) {
  const dir = await mkdtemp(path.join(tmpdir(), `cat-cache-${slug}-`));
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
  return {
    id: slug,
    version: '1.0.0',
    updated: '2026-12-08',
    tarball,
    integrity,
    bytes: bytes.length,
    engines: { atd: '^1.0.0' },
    layer: 1,
    category: 'productivity',
    title: { en: slug, zh: slug },
    tagline: { en: `${slug} tagline`, zh: `${slug} 标语` },
    summary: { en: `${slug} summary`, zh: `${slug} 简介` },
    icon: null,
    setupKind: 'oauth',
    featured: false,
  };
}

before(async () => {
  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/plugins/catalog.json') {
      catalogHits += 1;
      if (catalogStatus !== 200) {
        res.writeHead(catalogStatus).end('upstream error');
        return;
      }
      if (req.headers['if-none-match'] === catalogEtag) {
        res.writeHead(304, { etag: catalogEtag }).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', etag: catalogEtag });
      res.end(JSON.stringify({ version: 1, generatedAt: '2026-12-08', plugins: catalogEntries }));
      return;
    }
    const tgz = catalogTarballs.get(url);
    if (tgz) {
      res.writeHead(200, { 'content-type': 'application/gzip' }).end(tgz);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  catalogServerUrl = `http://127.0.0.1:${port}/plugins/catalog.json`;
  closeCatalogServer = () => new Promise<void>((resolve) => server.close(() => resolve()));

  catalogEntries = [
    await packEntry('linear', {
      'plugin.json': JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'linear',
        version: '1.0.0',
        description: 'Linear MCP',
      }),
      'mcp.json': JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
        mcpServers: { linear: { type: 'streamable-http', url: 'https://mcp.linear.app/mcp' } },
      }),
    }),
    await packEntry('notion', {
      'plugin.json': JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'notion',
        version: '1.0.0',
        description: 'Notion MCP',
      }),
    }),
  ];

  prevCatalogUrl = process.env.ATD_PLUGIN_CATALOG_URL;
  process.env.ATD_PLUGIN_CATALOG_URL = catalogServerUrl;
  harness = await startTestService();
  api = client(harness);
});

after(async () => {
  if (prevCatalogUrl === undefined) delete process.env.ATD_PLUGIN_CATALOG_URL;
  else process.env.ATD_PLUGIN_CATALOG_URL = prevCatalogUrl;
  await harness.stop();
  await closeCatalogServer();
  for (const dir of temporary) await rm(dir, { recursive: true, force: true });
});

test('GET /v1/plugins/catalog supports TTL cache, ETag 304, offline fallback, file override, and live enrichment', async () => {
  const prev = parse(
    PluginInstallPreviewSchema,
    (await api.send('/v1/plugins/preview', 'POST', { source: { kind: 'catalog', id: 'linear' } }))
      .json,
  );
  await api.send('/v1/plugins/install', 'POST', { previewId: prev.previewId, enable: true });

  catalogHits = 0;
  const firstRes = await api.send('/v1/plugins/catalog', 'GET');
  assert.equal(firstRes.status, 200, firstRes.text);
  const first = parse(MarketplaceCatalogResponseSchema, firstRes.json);
  assert.equal(first.stale, false);
  assert.equal(catalogHits, 1);

  const linear = first.plugins.find((p) => p.id === 'linear');
  assert.deepEqual(
    {
      installed: linear?.installed,
      enabled: linear?.enabled,
      needsConfig: linear?.needsConfig,
      mcpServerIds: linear?.mcpServerIds,
      connectionState: linear?.connectionState,
    },
    {
      installed: true,
      enabled: true,
      needsConfig: false,
      mcpServerIds: ['linear:linear'],
      connectionState: 'disconnected',
    },
  );
  const notion = first.plugins.find((p) => p.id === 'notion');
  assert.equal(notion?.installed, false);
  assert.equal(notion?.connectionState, 'none');

  // Within TTL: served from disk cache with 0 network requests.
  await api.send('/v1/plugins/catalog', 'GET');
  assert.equal(catalogHits, 1);

  // After TTL: sends If-None-Match and refreshes on 304 Not Modified.
  const host = await PluginHost.for(harness.config.paths.root);
  const mcp = () =>
    McpAuthority.authorityFor({
      serviceId: harness.config.serviceId,
      dataDir: harness.config.paths.root,
      cwd: harness.config.paths.root,
      events: harness.service.events,
      confirms: harness.service.confirms,
      resources: harness.service.resources,
      log: harness.service.log,
    });
  const afterTtl = await readMarketplaceCatalog({
    dataDir: harness.config.paths.root,
    log: harness.service.log,
    view: await host.view(),
    mcp,
    now: Date.now() + 20 * 60 * 1000,
    catalogUrl: catalogServerUrl,
  });
  assert.equal(afterTtl.stale, false);
  assert.equal(catalogHits, 2);

  // Upstream failure serves cached catalog marked stale and offline.
  catalogStatus = 503;
  const stale = await readMarketplaceCatalog({
    dataDir: harness.config.paths.root,
    log: harness.service.log,
    view: await host.view(),
    mcp,
    now: Date.now() + 45 * 60 * 1000,
    catalogUrl: catalogServerUrl,
  });
  catalogStatus = 200;
  assert.equal(stale.stale, true);
  assert.equal(stale.offline, true);
  assert.equal(stale.plugins.length, 2);

  // Cold profile offline fallback returns empty plugins list; local catalogFile override with
  // only an uninstalled plugin never loads McpAuthority.
  const coldDir = await mkdtemp(path.join(tmpdir(), 'cold-cat-'));
  temporary.push(coldDir);
  const cold = await readMarketplaceCatalog({
    dataDir: coldDir,
    log: harness.service.log,
    view: await host.view(),
    mcp: () => Promise.reject(new Error('unused')),
    catalogUrl: 'http://127.0.0.1:1/unreachable.json',
  });
  assert.deepEqual(
    { stale: cold.stale, offline: cold.offline, count: cold.plugins.length },
    { stale: true, offline: true, count: 0 },
  );

  const overrideFile = path.join(coldDir, 'local-catalog.json');
  await writeFile(
    overrideFile,
    JSON.stringify({ version: 1, generatedAt: '2026-12-08', plugins: [catalogEntries[1]] }),
  );
  const fromFile = await readMarketplaceCatalog({
    dataDir: coldDir,
    log: harness.service.log,
    view: await host.view(),
    mcp: () => Promise.reject(new Error('unused')),
    catalogFile: overrideFile,
  });
  assert.equal(fromFile.stale, false);
  assert.equal(fromFile.plugins.length, 1);
});

test('deriveMarketplaceConnectionState prioritizes config, approval, auth, error, connecting, and ready', () => {
  const row = (state: string, approval = 'notRequired') =>
    new Map([
      [
        'p:s',
        {
          serverId: 'p:s',
          connectionId: 'c1',
          configRevision: 1,
          state: state as 'ready',
          toolCount: 1,
          resourceCount: 0,
          promptCount: 0,
          disabled: false,
          lastError: '',
          pluginId: 'p',
          readOnly: true,
          approval: approval as 'notRequired',
        },
      ],
    ]);
  const base = {
    installed: true,
    enabled: true,
    needsConfig: false,
    enabledServerIds: ['p:s'],
    allServerIds: ['p:s'],
  };
  assert.equal(
    deriveMarketplaceConnectionState({ ...base, installed: false, mcpRows: new Map() }),
    'none',
  );
  assert.equal(
    deriveMarketplaceConnectionState({
      ...base,
      enabled: false,
      needsConfig: true,
      allServerIds: [],
      enabledServerIds: [],
      mcpRows: new Map(),
    }),
    'none',
  );
  assert.equal(
    deriveMarketplaceConnectionState({
      ...base,
      enabled: false,
      needsConfig: true,
      mcpRows: new Map(),
    }),
    'disconnected',
  );
  assert.equal(
    deriveMarketplaceConnectionState({ ...base, needsConfig: true, mcpRows: new Map() }),
    'needs_config',
  );
  assert.equal(
    deriveMarketplaceConnectionState({ ...base, mcpRows: row('disconnected', 'required') }),
    'needs_approval',
  );
  assert.equal(
    deriveMarketplaceConnectionState({ ...base, mcpRows: row('auth_required') }),
    'auth_required',
  );
  assert.equal(deriveMarketplaceConnectionState({ ...base, mcpRows: row('error') }), 'error');
  assert.equal(
    deriveMarketplaceConnectionState({ ...base, mcpRows: row('connecting') }),
    'connecting',
  );
  assert.equal(deriveMarketplaceConnectionState({ ...base, mcpRows: row('ready') }), 'ready');
});
