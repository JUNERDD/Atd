import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import * as tar from 'tar';
import { ATD_HOST_API_VERSION } from '@atd/agent-contracts';
import type { SecretStore } from '@atd/plugin-kit';
import { createPluginInstaller, DEFAULT_CATALOG_URL } from '@atd/plugin-kit/node';
import { createLogger } from '../dist/logging.js';
import { readMarketplaceCatalog } from '../dist/plugins/catalog-cache.js';
import {
  clearDevCatalog,
  createDevCatalogFetch,
  DEV_WEBSITE_PLUGINS_DIR,
  isDevCatalogEnabled,
  resolveDevCatalogFile,
  setDevCatalogEnabled,
} from '../dist/plugins/dev-catalog.js';
import type { PluginView } from '../dist/plugins/host.js';

const temporary: string[] = [];
const log = createLogger('error');

const emptyView: PluginView = {
  catalog: { plugins: [], items: [], conflicts: [] },
  installed: [],
  state: { version: 2, disabled: [], items: {}, config: {}, reviews: {} },
  host: {
    plugins: [],
    skills: { atd: [], shared: [], disabled: new Set() },
    descriptions: new Map(),
    titles: new Map(),
    diagnostics: new Map(),
    commands: [],
  },
};

const noopSecrets: SecretStore = {
  get: async () => null,
  set: async () => {},
  delete: async () => {},
};

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

function makeCatalogEntry(id: string, tarball: string, integrity: string, bytes: number) {
  return {
    id,
    version: '1.0.0',
    updated: '2026-12-08',
    tarball,
    integrity,
    bytes,
    engines: { atd: '^1.0.0' },
    layer: 1,
    category: 'developer',
    title: { en: id, zh: id },
    tagline: { en: `${id} tagline`, zh: `${id} 标语` },
    summary: { en: `${id} summary`, zh: `${id} 简介` },
    icon: null,
    setupKind: 'instant',
    featured: false,
  };
}

async function packPluginTarball(pluginsDir: string, id: string) {
  const stage = await makeTempDir(`dev-cat-stage-${id}-`);
  const pkgRoot = path.join(stage, 'package');
  await mkdir(pkgRoot, { recursive: true });
  await writeFile(
    path.join(pkgRoot, 'plugin.json'),
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: id,
      version: '1.0.0',
      description: `${id} test plugin`,
    }),
    'utf8',
  );
  const packagesDir = path.join(pluginsDir, 'packages');
  await mkdir(packagesDir, { recursive: true });
  const filename = `${id}-0123456789abcdef.tgz`;
  const tgzPath = path.join(packagesDir, filename);
  await tar.create({ gzip: true, cwd: stage, file: tgzPath }, ['package']);
  const bytes = await readFile(tgzPath);
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  return makeCatalogEntry(id, `/plugins/packages/${filename}`, integrity, bytes.length);
}

after(async () => {
  await Promise.all(temporary.map((dir) => rm(dir, { recursive: true, force: true })));
});

test('development mode overrides stale remote catalog-cache.json with local website build', async () => {
  const dataDir = await makeTempDir('dev-cat-data-');
  const pluginsDir = await makeTempDir('dev-cat-web-');
  const localEntries = [
    await packPluginTarball(pluginsDir, 'local-one'),
    await packPluginTarball(pluginsDir, 'local-two'),
  ];
  await writeFile(
    path.join(pluginsDir, 'catalog.json'),
    JSON.stringify({ version: 1, generatedAt: '2026-12-08', plugins: localEntries }),
    'utf8',
  );

  // Seed a fresh remote cache matching what a previous run fetched from production atd.best.
  const staleEntries = Array.from({ length: 6 }, (_, i) =>
    makeCatalogEntry(
      `remote-${i}`,
      `/plugins/packages/remote-${i}-0123456789abcdef.tgz`,
      'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
      100,
    ),
  );
  await mkdir(path.join(dataDir, 'plugin-host'), { recursive: true });
  await writeFile(
    path.join(dataDir, 'plugin-host', 'catalog-cache.json'),
    JSON.stringify({
      url: DEFAULT_CATALOG_URL,
      fetchedAt: Date.now(),
      generatedAt: '2026-12-04',
      plugins: staleEntries,
    }),
    'utf8',
  );

  const nonDev = await readMarketplaceCatalog({
    dataDir,
    log,
    view: emptyView,
    mcp: () => Promise.reject(new Error('unused')),
    catalogUrl: DEFAULT_CATALOG_URL,
    development: false,
    devPluginsDir: pluginsDir,
  });
  assert.equal(nonDev.plugins.length, 6);

  setDevCatalogEnabled(dataDir, true);
  assert.equal(isDevCatalogEnabled(dataDir), true);
  try {
    const dev = await readMarketplaceCatalog({
      dataDir,
      log,
      view: emptyView,
      mcp: () => Promise.reject(new Error('unused')),
      devPluginsDir: pluginsDir,
    });
    assert.equal(dev.stale, false);
    assert.deepEqual(
      dev.plugins.map((p) => p.id),
      ['local-one', 'local-two'],
    );
  } finally {
    clearDevCatalog(dataDir);
    assert.equal(isDevCatalogEnabled(dataDir), false);
  }
});

test('createDevCatalogFetch serves local catalog and tarballs offline with full SRI check', async () => {
  const pluginsDir = await makeTempDir('dev-cat-fetch-');
  const installRoot = await makeTempDir('dev-cat-install-');
  const entry = await packPluginTarball(pluginsDir, 'offline-dev-plugin');
  await writeFile(
    path.join(pluginsDir, 'catalog.json'),
    JSON.stringify({ version: 1, generatedAt: '2026-12-08', plugins: [entry] }),
    'utf8',
  );

  const fetch = createDevCatalogFetch({
    enabled: () => true,
    pluginsDir,
    baseFetch: async () => {
      throw new Error('unexpected network fetch');
    },
  });
  const installer = createPluginInstaller({
    root: installRoot,
    secrets: noopSecrets,
    hostApiVersion: ATD_HOST_API_VERSION,
    fetch,
  });

  const preview = await installer.preview({ kind: 'catalog', id: 'offline-dev-plugin' });
  assert.equal(preview.plugin.manifest.name, 'offline-dev-plugin');
  const installed = await installer.install(preview.previewId);
  assert.equal(installed.id, 'offline-dev-plugin');
  assert.equal(installed.source.kind, 'catalog');
});

test('dev catalog respects ATD_PLUGIN_CATALOG_URL override and blocks path traversal', async () => {
  const parentDir = await makeTempDir('dev-cat-sec-');
  const pluginsDir = path.join(parentDir, 'plugins');
  await mkdir(path.join(pluginsDir, 'packages'), { recursive: true });
  await writeFile(
    path.join(pluginsDir, 'catalog.json'),
    JSON.stringify({ version: 1, generatedAt: '2026-12-08', plugins: [] }),
    'utf8',
  );
  await writeFile(path.join(parentDir, 'secret.tgz'), 'top-secret', 'utf8');

  let baseCalls = 0;
  const fetch = createDevCatalogFetch({
    enabled: () => true,
    pluginsDir,
    baseFetch: async () => {
      baseCalls += 1;
      return new Response('fallback', { status: 200 });
    },
  });

  // Encoded slash bypasses URL dot-segment normalization; our path.relative guard rejects it with 400.
  const encodedSlash = await fetch('https://atd.best/plugins/packages/..%2f..%2fsecret.tgz');
  assert.equal(encodedSlash.status, 400);
  assert.equal(baseCalls, 0);

  // WHATWG URL normalizes %2e%2e/%2e%2e outside /plugins/packages/, so it never reads the local file.
  const normalizedDot = await fetch('https://atd.best/plugins/packages/%2e%2e/%2e%2e/secret.tgz');
  assert.notEqual(await normalizedDot.text(), 'top-secret');
  assert.equal(baseCalls, 1);

  const missing = await fetch('https://atd.best/plugins/packages/missing-0123456789abcdef.tgz');
  assert.equal(missing.status, 404);
  assert.equal(baseCalls, 1);

  const prevUrl = process.env.ATD_PLUGIN_CATALOG_URL;
  process.env.ATD_PLUGIN_CATALOG_URL = 'http://127.0.0.1:4321/plugins/catalog.json';
  try {
    assert.equal(await resolveDevCatalogFile({ enabled: true, pluginsDir }), null);
    const bypassed = await fetch(DEFAULT_CATALOG_URL);
    assert.equal(await bypassed.text(), 'fallback');
    assert.equal(baseCalls, 2);
  } finally {
    if (prevUrl === undefined) delete process.env.ATD_PLUGIN_CATALOG_URL;
    else process.env.ATD_PLUGIN_CATALOG_URL = prevUrl;
  }
});

test('workspace built website catalog resolves all local entries when built on disk', async () => {
  const builtCatalog = path.join(DEV_WEBSITE_PLUGINS_DIR, 'catalog.json');
  const exists = await access(builtCatalog)
    .then(() => true)
    .catch(() => false);
  if (!exists) return;

  const resolved = await resolveDevCatalogFile({ enabled: true });
  assert.equal(resolved, builtCatalog);

  const dataDir = await makeTempDir('dev-cat-workspace-');
  const result = await readMarketplaceCatalog({
    dataDir,
    log,
    view: emptyView,
    mcp: () => Promise.reject(new Error('unused')),
    development: true,
  });
  const websitePluginsRoot = path.resolve(DEV_WEBSITE_PLUGINS_DIR, '..', '..', '..', 'plugins');
  const expectedPlugins = (await readdir(websitePluginsRoot, { withFileTypes: true })).filter(
    (entry) => entry.isDirectory() && !entry.name.startsWith('.'),
  ).length;
  assert.equal(result.stale, false);
  assert.equal(result.plugins.length, expectedPlugins);
});
