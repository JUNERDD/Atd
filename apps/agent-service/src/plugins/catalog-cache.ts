import { readFile } from 'node:fs/promises';
import {
  MarketplaceCatalogEntrySchema,
  type AppLanguage,
  type MarketplaceCatalogResponse,
} from '@atd/agent-contracts';
import type { SignedPluginCatalog } from '@atd/plugin-kit/node';
import { Value } from 'typebox/value';
import { atomicWrite } from '../config.js';
import type { Logger } from '../logging.js';
import type { McpAuthority } from '../mcp/authority.js';
import {
  enrichMarketplaceCatalog,
  type RawCatalogPlugin,
  type RawCatalogSnapshot,
} from './catalog-enrich.js';
import { marketplaceSourceFor, type MarketplaceSourceOverrides } from './catalog-source.js';
import { pluginHostPath, type PluginView } from './host.js';

export const CATALOG_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CATALOG_BYTES = 4 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

interface StoredCatalogCache {
  url: string;
  fetchedAt: number;
  etag?: string;
  generatedAt: string;
  plugins: RawCatalogPlugin[];
}

const inflightFetches = new Map<string, Promise<RawCatalogSnapshot>>();
type Source = Awaited<ReturnType<typeof marketplaceSourceFor>>;
// Keep only public metadata. Each run supplies its own frozen installation state.
const localEntries = new WeakMap<Source, RawCatalogPlugin[]>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeRawPlugin(item: unknown): RawCatalogPlugin | null {
  if (!isRecord(item)) return null;
  const candidate = {
    id: item.id,
    version: item.version,
    updated: item.updated,
    tarball: item.tarball,
    integrity: item.integrity,
    bytes: item.bytes,
    engines: item.engines,
    layer: item.layer,
    category: item.category === 'integrations' ? 'developer' : item.category,
    title: item.title,
    tagline: item.tagline ?? item.summary,
    summary: item.summary,
    icon: item.icon === undefined ? null : item.icon,
    setupKind: item.setupKind ?? 'instant',
    featured: typeof item.featured === 'boolean' ? item.featured : false,
    ...(typeof item.authOptional === 'boolean' ? { authOptional: item.authOptional } : {}),
    ...(Array.isArray(item.prerequisites) ? { prerequisites: item.prerequisites } : {}),
    installed: false,
    enabled: false,
    needsConfig: false,
    mcpServerIds: [],
    connectionState: 'none' as const,
  };
  if (!Value.Check(MarketplaceCatalogEntrySchema, candidate)) return null;
  const {
    installed: _installed,
    enabled: _enabled,
    needsConfig: _needsConfig,
    mcpServerIds: _mcpServerIds,
    connectionState: _connectionState,
    ...raw
  } = candidate;
  return raw;
}

function parseCatalogDocument(doc: unknown): { generatedAt: string; plugins: RawCatalogPlugin[] } {
  if (!isRecord(doc) || doc.version !== 1 || !Array.isArray(doc.plugins)) {
    throw new Error('The plugin catalog document is not a supported version 1 catalog.');
  }
  const generatedAt =
    typeof doc.generatedAt === 'string' && doc.generatedAt.length <= 64
      ? doc.generatedAt
      : new Date().toISOString();
  const plugins = doc.plugins
    .map((entry) => normalizeRawPlugin(entry))
    .filter((entry): entry is RawCatalogPlugin => entry !== null);
  return { generatedAt, plugins };
}

function cacheFilePath(dataDir: string): string {
  return pluginHostPath(dataDir, 'catalog-cache.json');
}

async function readStoredCache(dataDir: string): Promise<StoredCatalogCache | null> {
  const text = await readFile(cacheFilePath(dataDir), 'utf8').catch(() => null);
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      !isRecord(parsed) ||
      typeof parsed.url !== 'string' ||
      typeof parsed.fetchedAt !== 'number' ||
      typeof parsed.generatedAt !== 'string' ||
      !Array.isArray(parsed.plugins)
    ) {
      return null;
    }
    const plugins = parsed.plugins
      .map((entry) => normalizeRawPlugin(entry))
      .filter((entry): entry is RawCatalogPlugin => entry !== null);
    return {
      url: parsed.url,
      fetchedAt: parsed.fetchedAt,
      ...(typeof parsed.etag === 'string' && parsed.etag ? { etag: parsed.etag } : {}),
      generatedAt: parsed.generatedAt,
      plugins,
    };
  } catch {
    return null;
  }
}

async function readResponseTextCapped(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    total += step.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`The plugin catalog exceeded ${maxBytes} bytes.`);
    }
    chunks.push(step.value);
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

type CatalogDocument = Pick<StoredCatalogCache, 'generatedAt' | 'plugins'>;

function offlineFallback(cached: CatalogDocument | null): RawCatalogSnapshot {
  if (cached) {
    return {
      generatedAt: cached.generatedAt,
      stale: true,
      offline: true,
      plugins: cached.plugins,
    };
  }
  return { generatedAt: new Date().toISOString(), stale: true, offline: true, plugins: [] };
}

async function readCachedSignedCatalog(
  catalog: SignedPluginCatalog,
): Promise<CatalogDocument | null> {
  try {
    const bytes = await catalog.readCachedCatalogForDisplay();
    return parseCatalogDocument(JSON.parse(bytes.toString('utf8')));
  } catch {
    return null;
  }
}

interface MarketplaceReadOptions extends MarketplaceSourceOverrides {
  now?: number;
  ttlMs?: number;
  fetchImpl?: typeof globalThis.fetch;
}

async function fetchRawCatalog(
  dataDir: string,
  log: Logger,
  options: MarketplaceReadOptions,
): Promise<RawCatalogSnapshot> {
  const hasOverrides =
    options.catalogFile !== undefined ||
    options.catalogUrl !== undefined ||
    options.development !== undefined ||
    options.devPluginsDir !== undefined;
  const source = await marketplaceSourceFor(dataDir, hasOverrides ? options : undefined);
  const snapshot = await fetchSource(source, dataDir, log, options);
  localEntries.set(source, snapshot.plugins);
  return snapshot;
}

async function fetchSource(
  source: Source,
  dataDir: string,
  log: Logger,
  options: MarketplaceReadOptions,
): Promise<RawCatalogSnapshot> {
  if (source.kind === 'signed') {
    try {
      const document = parseCatalogDocument(
        JSON.parse((await source.catalog.readCatalog()).toString('utf8')),
      );
      return { ...document, stale: false };
    } catch (error) {
      log.warn('Signed plugin catalog refresh failed; serving cached fallback.', {
        error: String(error),
      });
      return offlineFallback(await readCachedSignedCatalog(source.catalog));
    }
  }
  if (source.kind === 'file') {
    try {
      const doc = parseCatalogDocument(JSON.parse(await readFile(source.file, 'utf8')));
      return { generatedAt: doc.generatedAt, stale: false, plugins: doc.plugins };
    } catch (error) {
      log.warn('Local plugin catalog file could not be read.', {
        catalogFile: source.file,
        error: String(error),
      });
      return offlineFallback(await readStoredCache(dataDir));
    }
  }

  const catalogUrl = source.url;
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? CATALOG_CACHE_TTL_MS;
  const cached = await readStoredCache(dataDir);
  const matchedCache = cached?.url === catalogUrl ? cached : null;
  if (matchedCache && now - matchedCache.fetchedAt < ttlMs) {
    return { generatedAt: matchedCache.generatedAt, stale: false, plugins: matchedCache.plugins };
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  try {
    const parsedUrl = new URL(catalogUrl);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error(`Unsupported catalog protocol "${parsedUrl.protocol}".`);
    }
    if (parsedUrl.username || parsedUrl.password) {
      throw new Error('The plugin catalog URL must not carry credentials.');
    }
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(matchedCache?.etag ? { 'if-none-match': matchedCache.etag } : {}),
    };
    const response = await fetchFn(catalogUrl, {
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (response.url && new URL(response.url).origin !== parsedUrl.origin) {
      throw new Error('Refused cross-origin plugin catalog redirect.');
    }
    if (response.status === 304 && matchedCache) {
      const etag = response.headers.get('etag')?.trim() || matchedCache.etag;
      const refreshed: StoredCatalogCache = {
        ...matchedCache,
        fetchedAt: now,
        ...(etag ? { etag } : {}),
      };
      await atomicWrite(cacheFilePath(dataDir), refreshed).catch(() => undefined);
      return { generatedAt: refreshed.generatedAt, stale: false, plugins: refreshed.plugins };
    }
    if (!response.ok) throw new Error(`The plugin catalog answered ${response.status}.`);
    const doc = parseCatalogDocument(
      JSON.parse(await readResponseTextCapped(response, MAX_CATALOG_BYTES)),
    );
    const etag = response.headers.get('etag')?.trim();
    const nextCache: StoredCatalogCache = {
      url: catalogUrl,
      fetchedAt: now,
      ...(etag ? { etag } : {}),
      generatedAt: doc.generatedAt,
      plugins: doc.plugins,
    };
    await atomicWrite(cacheFilePath(dataDir), nextCache).catch((error: unknown) => {
      log.warn('Plugin catalog cache write failed.', { error: String(error) });
    });
    return { generatedAt: doc.generatedAt, stale: false, plugins: doc.plugins };
  } catch (error) {
    log.warn('Plugin catalog fetch failed; serving cached fallback.', {
      catalogUrl,
      error: error instanceof Error ? error.message : String(error),
    });
    return offlineFallback(matchedCache);
  }
}

/**
 * Fetches or serves the cached marketplace catalog and enriches every entry with live installation,
 * enablement, configuration, MCP server ids, and connection state (`GET /v1/plugins/catalog`).
 */
export async function readMarketplaceCatalog(
  input: MarketplaceReadOptions & {
    dataDir: string;
    log: Logger;
    view: PluginView;
    mcp: () => Promise<McpAuthority>;
  },
): Promise<MarketplaceCatalogResponse> {
  const bypassInflight = input.now !== undefined || input.fetchImpl !== undefined;
  const key = `${input.dataDir}\0${input.development ?? ''}\0${input.devPluginsDir ?? ''}\0${input.catalogFile ?? ''}\0${input.catalogUrl ?? ''}`;
  let pending = bypassInflight ? undefined : inflightFetches.get(key);
  if (!pending) {
    pending = fetchRawCatalog(input.dataDir, input.log, input);
    if (!bypassInflight) {
      inflightFetches.set(key, pending);
      const clear = () => {
        if (inflightFetches.get(key) === pending) inflightFetches.delete(key);
      };
      void pending.then(clear, clear);
    }
  }
  return enrichMarketplaceCatalog(await pending, input.view, input.mcp);
}

async function readLocalCatalog(dataDir: string, source: Source): Promise<CatalogDocument | null> {
  if (source.kind === 'signed') return readCachedSignedCatalog(source.catalog);
  if (source.kind === 'file') {
    try {
      return parseCatalogDocument(JSON.parse(await readFile(source.file, 'utf8')));
    } catch {
      return readStoredCache(dataDir);
    }
  }
  const cached = await readStoredCache(dataDir);
  return cached?.url === source.url ? cached : null;
}

/** No network or MCP status queries on the prompt path. A marketplace refresh replaces the list. */
export async function localMarketplaceEntries(dataDir: string): Promise<RawCatalogPlugin[]> {
  const source = await marketplaceSourceFor(dataDir);
  const current = localEntries.get(source);
  if (current) return current;
  const disk = await readLocalCatalog(dataDir, source);
  if (disk && !localEntries.has(source)) localEntries.set(source, disk.plugins);
  return localEntries.get(source) ?? [];
}

/** Reads a marketplace plugin's localized display title from local disk only (never fetches). */
export async function readCachedPluginTitle(
  dataDir: string,
  pluginId: string,
  language: AppLanguage,
): Promise<string | null> {
  const catalog = await readLocalCatalog(dataDir, await marketplaceSourceFor(dataDir));
  const entry = catalog?.plugins.find((item) => item.id === pluginId);
  if (!entry) return null;
  return language === 'zh-CN' ? entry.title.zh : entry.title.en;
}
