import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isPluginName } from '../model/names.js';
import type { FetchedSource } from './fetch.js';
import { droppedLinkWarning } from './fetch-local.js';
import type { FetchLimits } from './installer.js';
import { verifyIntegrity } from './npm-spec.js';
import { MAX_CATALOG_BYTES, type SignedCatalogSnapshot } from './signed-catalog.js';
import { extractTarball, readCapped } from './tarball.js';

export const DEFAULT_CATALOG_URL = 'https://atd.best/plugins/catalog.json';

const STRONG_SRI_PREFIX = /^(?:sha512|sha384|sha256)-\S+/;

interface CatalogPluginEntry {
  version: string;
  tarball: string;
  integrity: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCatalogUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`The plugin catalog URL "${raw}" is not valid.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`The plugin catalog URL must use http or https (got "${parsed.protocol}").`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('The plugin catalog URL must not contain credentials.');
  }
  return parsed;
}

function assertSameOrigin(raw: string, expectedOrigin: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`The ${label} URL "${raw}" is not valid.`);
  }
  if (parsed.origin !== expectedOrigin) {
    throw new Error(
      `Refused cross-origin ${label} (${parsed.origin}); expected ${expectedOrigin}.`,
    );
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error(`The ${label} URL must not contain credentials.`);
  }
  return parsed;
}

function selectCatalogEntry(doc: unknown, id: string): CatalogPluginEntry {
  if (!isRecord(doc) || doc.version !== 1 || !Array.isArray(doc.plugins)) {
    throw new Error('The plugin catalog document is not a supported version 1 catalog.');
  }
  const entry = doc.plugins.find((item) => isRecord(item) && item.id === id);
  if (!isRecord(entry)) {
    throw new Error(`"${id}" was not found in the plugin catalog.`);
  }
  const version = typeof entry.version === 'string' ? entry.version.trim() : '';
  if (version === '') {
    throw new Error(`Catalog entry "${id}" is missing a valid version.`);
  }
  const tarball = typeof entry.tarball === 'string' ? entry.tarball.trim() : '';
  if (tarball === '') {
    throw new Error(`Catalog entry "${id}" is missing a tarball URL.`);
  }
  const integrity = typeof entry.integrity === 'string' ? entry.integrity.trim() : '';
  if (!STRONG_SRI_PREFIX.test(integrity)) {
    throw new Error(
      `Catalog entry "${id}" must provide a strong SRI integrity (sha512, sha384, or sha256).`,
    );
  }
  return { version, tarball, integrity };
}

async function signedEntry(snapshot: SignedCatalogSnapshot, id: string) {
  const entry = selectCatalogEntry(JSON.parse((await snapshot.readCatalog()).toString('utf8')), id);
  const prefix = `/plugins/packages/${id}-`;
  if (
    !entry.tarball.startsWith(prefix) ||
    !/^[a-f0-9]{16}\.tgz$/.test(entry.tarball.slice(prefix.length))
  ) {
    throw new Error(`The signed catalog tarball path for "${id}" is invalid.`);
  }
  return { ...entry, target: entry.tarball.slice(1) };
}

export async function fetchSignedCatalog(
  id: string,
  paths: { tree: string; workDir: string },
  limits: FetchLimits,
  snapshot: SignedCatalogSnapshot,
): Promise<FetchedSource> {
  const entry = await signedEntry(snapshot, id);
  const archive = path.join(paths.workDir, 'package.tgz');
  try {
    await snapshot.downloadPackage(entry.target, entry.integrity, limits.maxBytes, archive);
    const dropped = await extractTarball(archive, paths.tree, limits);
    return {
      source: { kind: 'catalog', id },
      resolved: { version: entry.version, integrity: entry.integrity },
      ...(dropped.length > 0 ? { warnings: dropped.map(droppedLinkWarning) } : {}),
    };
  } finally {
    await rm(archive, { force: true });
  }
}

export async function checkSignedCatalogPreview(
  snapshot: SignedCatalogSnapshot,
  id: string,
  resolved: FetchedSource['resolved'],
  maxBytes: number,
): Promise<void> {
  const entry = await signedEntry(snapshot, id);
  if (entry.version !== resolved.version || entry.integrity !== resolved.integrity) {
    throw new Error(`The signed catalog changed "${id}"; request a new install preview.`);
  }
  await snapshot.checkPackage(entry.target, entry.integrity, maxBytes);
}

/**
 * Resolves a plugin id against the curated plugin catalog, enforces same-origin downloads and
 * strong SRI integrity, and extracts the npm-layout tarball into `paths.tree`.
 */
export async function fetchCatalog(
  id: string,
  paths: { tree: string; workDir: string },
  options: { catalogUrl: string; fetch: typeof globalThis.fetch; limits: FetchLimits },
): Promise<FetchedSource> {
  if (!isPluginName(id)) {
    throw new Error(`"${id}" is not a valid catalog plugin id.`);
  }
  const parsedCatalogUrl = parseCatalogUrl(options.catalogUrl);
  const catalogOrigin = parsedCatalogUrl.origin;

  const catalogResponse = await options.fetch(options.catalogUrl, {
    headers: { accept: 'application/json' },
  });
  if (!catalogResponse.ok) {
    throw new Error(`The plugin catalog answered ${catalogResponse.status}.`);
  }
  if (catalogResponse.url !== '') {
    assertSameOrigin(catalogResponse.url, catalogOrigin, 'catalog redirect');
  }
  const catalogBytes = await readCapped(
    catalogResponse,
    Math.min(options.limits.maxBytes, MAX_CATALOG_BYTES),
    'plugin catalog',
  );
  let doc: unknown;
  try {
    doc = JSON.parse(catalogBytes.toString('utf8'));
  } catch {
    throw new Error('The plugin catalog returned invalid JSON.');
  }
  const entry = selectCatalogEntry(doc, id);

  let tarballUrl: URL;
  try {
    tarballUrl = new URL(entry.tarball, parsedCatalogUrl);
  } catch {
    throw new Error(`Catalog entry "${id}" has an invalid tarball URL "${entry.tarball}".`);
  }
  assertSameOrigin(tarballUrl.href, catalogOrigin, 'catalog tarball');

  const tarballResponse = await options.fetch(tarballUrl.href);
  if (!tarballResponse.ok) {
    throw new Error(
      `Downloading catalog plugin "${id}@${entry.version}" failed with ${tarballResponse.status}.`,
    );
  }
  if (tarballResponse.url !== '') {
    assertSameOrigin(tarballResponse.url, catalogOrigin, 'catalog tarball redirect');
  }
  const tarball = await readCapped(tarballResponse, options.limits.maxBytes, 'catalog tarball');
  const checked = verifyIntegrity(tarball, { integrity: entry.integrity });
  if (checked.warning !== undefined) {
    throw new Error(checked.warning);
  }

  const archivePath = path.join(paths.workDir, 'package.tgz');
  let dropped: string[];
  await writeFile(archivePath, tarball);
  try {
    dropped = await extractTarball(archivePath, paths.tree, options.limits);
  } finally {
    await rm(archivePath, { force: true });
  }
  return {
    source: { kind: 'catalog', id },
    resolved: { version: entry.version, integrity: checked.integrity },
    ...(dropped.length > 0 ? { warnings: dropped.map(droppedLinkWarning) } : {}),
  };
}
