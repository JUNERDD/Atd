import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { SignedPluginCatalog, type PluginInstallerOptions } from '@atd/plugin-kit/node';
import {
  createDevCatalogFetch,
  isDevCatalogEnabled,
  resolveDevCatalogFile,
} from './dev-catalog.js';
import officialRoot from './official-catalog-root.json' with { type: 'json' };

const officialUrl = 'https://plugins.atd.best/';
const officialMirror = 'https://atd-plugin-catalog.vercel.app/';

type MarketplaceSource =
  | { kind: 'signed'; catalog: SignedPluginCatalog }
  | { kind: 'file'; file: string }
  | { kind: 'url'; url: string };

export interface MarketplaceSourceOverrides {
  catalogFile?: string;
  catalogUrl?: string;
  development?: boolean;
  devPluginsDir?: string;
}

const sources = new Map<string, Promise<MarketplaceSource>>();

async function resolveMarketplaceSource(
  dataDir: string,
  overrides: MarketplaceSourceOverrides = {},
): Promise<MarketplaceSource> {
  const signedUrl = process.env.ATD_PLUGIN_CATALOG_TUF_URL?.trim();
  const rootFile = process.env.ATD_PLUGIN_CATALOG_TUF_ROOT?.trim();
  const mirrorOverride = process.env.ATD_PLUGIN_CATALOG_TUF_MIRROR_URL?.trim();
  if (!signedUrl && !rootFile && !mirrorOverride) {
    const file = overrides.catalogFile ?? process.env.ATD_PLUGIN_CATALOG_FILE?.trim();
    if (file) return { kind: 'file', file };
    const url = overrides.catalogUrl ?? process.env.ATD_PLUGIN_CATALOG_URL?.trim();
    if (url) return { kind: 'url', url };
    const devFile = await resolveDevCatalogFile({
      enabled: overrides.development ?? isDevCatalogEnabled(dataDir),
      ...(overrides.devPluginsDir === undefined ? {} : { pluginsDir: overrides.devPluginsDir }),
    });
    if (devFile) return { kind: 'file', file: devFile };
  }

  const url = signedUrl || officialUrl;
  const official = new URL(url).href === officialUrl;
  if ((!signedUrl && (rootFile || mirrorOverride)) || (!official && !rootFile)) {
    throw new Error('Set both signed marketplace URL and trusted root.');
  }
  const mirrorUrl = mirrorOverride || (official ? officialMirror : undefined);
  const trustedRoot = rootFile
    ? await readFile(rootFile)
    : Buffer.from(JSON.stringify(officialRoot));
  return {
    kind: 'signed',
    catalog: new SignedPluginCatalog({
      url,
      ...(mirrorUrl ? { mirrorUrl } : {}),
      trustedRoot,
      cacheDir: path.join(dataDir, 'plugin-host', 'tuf'),
    }),
  };
}

/** The marketplace and installer share the profile's source for the service lifetime. */
export function marketplaceSourceFor(
  dataDir: string,
  overrides?: MarketplaceSourceOverrides,
): Promise<MarketplaceSource> {
  if (overrides) return resolveMarketplaceSource(dataDir, overrides);
  let source = sources.get(dataDir);
  if (!source) {
    source = resolveMarketplaceSource(dataDir);
    sources.set(dataDir, source);
    void source.catch(() => {
      if (sources.get(dataDir) === source) sources.delete(dataDir);
    });
  }
  return source;
}

export function clearMarketplaceSource(dataDir: string): void {
  sources.delete(dataDir);
}

export async function marketplaceInstallerOptions(
  dataDir: string,
): Promise<Pick<PluginInstallerOptions, 'signedCatalog' | 'catalogUrl' | 'fetch'>> {
  const source = await marketplaceSourceFor(dataDir);
  switch (source.kind) {
    case 'signed':
      return { signedCatalog: source.catalog };
    case 'file':
      return { fetch: createDevCatalogFetch({ enabled: () => true, catalogFile: source.file }) };
    case 'url':
      return { catalogUrl: source.url };
  }
}
