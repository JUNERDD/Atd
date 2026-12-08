import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CATALOG_URL } from '@atd/plugin-kit/node';

/** The service package root: `src/plugins` in the repo and `dist/plugins` in a pack are two below it. */
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Built website plugin marketplace outputs (`catalog.json` and `packages/*.tgz`) in the repo checkout. */
export const DEV_WEBSITE_PLUGINS_DIR = path.resolve(
  PACKAGE_ROOT,
  '..',
  'website',
  'dist',
  'client',
  'plugins',
);

const DEFAULT_ORIGIN = new URL(DEFAULT_CATALOG_URL).origin;
const devProfiles = new Set<string>();

function profileKey(dataDir: string): string {
  return path.resolve(dataDir);
}

function hasExplicitCatalogOverride(): boolean {
  return Boolean(
    process.env.ATD_PLUGIN_CATALOG_FILE?.trim() || process.env.ATD_PLUGIN_CATALOG_URL?.trim(),
  );
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

/** Enables or disables local website plugin catalog resolution for a service profile's `dataDir`. */
export function setDevCatalogEnabled(dataDir: string, enabled: boolean): void {
  const key = profileKey(dataDir);
  if (enabled) devProfiles.add(key);
  else devProfiles.delete(key);
}

/** Clears the development catalog flag for a stopping service profile. */
export function clearDevCatalog(dataDir: string): void {
  devProfiles.delete(profileKey(dataDir));
}

/** Whether a service profile runs in `--development` mode for local plugin catalog resolution. */
export function isDevCatalogEnabled(dataDir: string): boolean {
  return devProfiles.has(profileKey(dataDir));
}

/**
 * Resolves the local built website `catalog.json` for `--development` services when no explicit
 * `ATD_PLUGIN_CATALOG_FILE` or `ATD_PLUGIN_CATALOG_URL` override is set. Returns `null` if the
 * website has not been built locally so the caller falls back to the remote catalog URL.
 */
export async function resolveDevCatalogFile(options: {
  enabled: boolean;
  pluginsDir?: string;
}): Promise<string | null> {
  if (!options.enabled || hasExplicitCatalogOverride()) return null;
  const root = path.resolve(options.pluginsDir ?? DEV_WEBSITE_PLUGINS_DIR);
  const file = path.join(root, 'catalog.json');
  return (await isRegularFile(file)) ? file : null;
}

/**
 * Wraps `fetch` so `--development` catalog installs serve `catalog.json` and `packages/*.tgz` from
 * the local website build when present, preserving same-origin and SHA-512 SRI verification.
 */
export function createDevCatalogFetch(options: {
  enabled: () => boolean;
  pluginsDir?: string;
  baseFetch?: typeof globalThis.fetch;
}): typeof globalThis.fetch {
  return async (input, init) => {
    const fallback = options.baseFetch ?? globalThis.fetch;
    if (!options.enabled() || hasExplicitCatalogOverride()) return fallback(input, init);

    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') return fallback(input, init);

    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return fallback(input, init);
    }
    if (
      parsed.origin !== DEFAULT_ORIGIN ||
      parsed.search !== '' ||
      parsed.username !== '' ||
      parsed.password !== ''
    ) {
      return fallback(input, init);
    }

    const isCatalog = parsed.pathname === '/plugins/catalog.json';
    const isTarball =
      parsed.pathname.startsWith('/plugins/packages/') && parsed.pathname.endsWith('.tgz');
    if (!isCatalog && !isTarball) return fallback(input, init);

    const root = path.resolve(options.pluginsDir ?? DEV_WEBSITE_PLUGINS_DIR);
    if (!(await isRegularFile(path.join(root, 'catalog.json')))) return fallback(input, init);

    let relPath: string;
    try {
      relPath = isCatalog
        ? 'catalog.json'
        : decodeURIComponent(parsed.pathname.slice('/plugins/'.length));
    } catch {
      return new Response('Invalid development catalog path.', { status: 400 });
    }
    if (relPath.includes('\0')) {
      return new Response('Invalid development catalog path.', { status: 400 });
    }

    const target = path.resolve(root, relPath);
    const rel = path.relative(root, target);
    if (
      rel === '' ||
      rel.startsWith('..') ||
      path.isAbsolute(rel) ||
      (isTarball && path.dirname(rel) !== 'packages')
    ) {
      return new Response('Invalid development catalog path.', { status: 400 });
    }

    if (!(await isRegularFile(target))) {
      return new Response('Local development catalog asset not found.', { status: 404 });
    }
    const bytes = await readFile(target);
    return new Response(method === 'HEAD' ? null : new Uint8Array(bytes), {
      status: 200,
      headers: {
        'content-type': target.endsWith('.json') ? 'application/json' : 'application/gzip',
      },
    });
  };
}

/** Profile-scoped `fetch` wrapper used by `PluginHost` to read local built catalog assets in dev. */
export function devCatalogFetchFor(dataDir: string): typeof globalThis.fetch {
  return createDevCatalogFetch({ enabled: () => isDevCatalogEnabled(dataDir) });
}
