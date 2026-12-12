import type {
  MarketplaceCatalogEntry,
  PluginDetail,
  PluginInstallPreview,
} from '@atd/agent-contracts';
import type { ServiceStatusView } from '../../client/service/ipc';
import { bridgeKeys } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import { serviceApi } from './extension-writes';
import { asInstallPreview } from './plugin-rows';
import { serviceListKeys } from './use-service';

type LocalesMap = Readonly<Record<string, Readonly<Record<string, string>>>> | undefined;

const LOCALE_REF = /^%([A-Za-z0-9._-]+)%$/;
const PREVIEW_TTL_BUFFER_MS = 15_000;
const EXPIRED_PREVIEW_PATTERN = /does not exist or has expired/i;

interface CachedCatalogPreview {
  preview: PluginInstallPreview;
  versionKey: string | null;
  epoch: string | number | null;
}

const previewCache = new Map<string, CachedCatalogPreview>();
const inFlightPreviews = new Map<string, Promise<PluginInstallPreview>>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function currentServiceEpoch(): string | number | null {
  return queryClient.getQueryData<ServiceStatusView>(bridgeKeys.serviceStatus)?.epoch ?? null;
}

function versionKeyOf(entry: MarketplaceCatalogEntry | null): string | null {
  if (!entry) return null;
  return entry.integrity || entry.version || null;
}

function isFreshRecord(
  record: CachedCatalogPreview,
  entry: MarketplaceCatalogEntry | null,
): boolean {
  const expiresAt = Date.parse(record.preview.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() + PREVIEW_TTL_BUFFER_MS) return false;
  if (record.epoch !== currentServiceEpoch()) return false;
  if (entry !== null) {
    const expected = versionKeyOf(entry);
    if (record.versionKey !== null && expected !== null && record.versionKey !== expected) {
      return false;
    }
    if (
      entry.integrity &&
      record.preview.resolved.integrity &&
      record.preview.resolved.integrity !== entry.integrity
    ) {
      return false;
    }
  }
  return true;
}

/** Resolves a `%key%` token against a plugin bundle's `locales` map. */
export function resolveLocaleText(locales: LocalesMap, text: string, language: string): string {
  const key = LOCALE_REF.exec(text)?.[1];
  if (!key || !locales) return text;
  const base = language.split('-')[0] ?? language;
  for (const tag of [language, base, 'en']) {
    const table = Object.hasOwn(locales, tag) ? locales[tag] : undefined;
    if (table && Object.hasOwn(table, key)) return table[key] ?? text;
  }
  return text;
}

/** True when a catalog install preview declares zero runtime code, capabilities, and hooks. */
export function hasZeroReviewPermissions(preview: PluginInstallPreview | null): boolean {
  return (
    preview !== null &&
    preview.plugin.atd?.runtime === undefined &&
    preview.review.capabilities.length === 0 &&
    preview.review.hooks.length === 0
  );
}

/** Localizes `%key%` tokens in a preview settings schema using the bundle's `locales` map. */
export function localizePreviewSchema(
  schema: Record<string, unknown>,
  locales: LocalesMap,
  language: string,
): Record<string, unknown> {
  if (!locales) return schema;
  const mapNode = (node: Record<string, unknown>) => ({
    ...node,
    ...(typeof node.title === 'string'
      ? { title: resolveLocaleText(locales, node.title, language) }
      : {}),
    ...(typeof node.description === 'string'
      ? { description: resolveLocaleText(locales, node.description, language) }
      : {}),
  });
  const root = mapNode(schema);
  if (!isRecord(schema.properties)) return root;
  const properties: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (!isRecord(prop)) {
      properties[key] = prop;
      continue;
    }
    const next: Record<string, unknown> = mapNode(prop);
    if (Array.isArray(prop.oneOf)) {
      next.oneOf = prop.oneOf.map((branch) => (isRecord(branch) ? mapNode(branch) : branch));
    }
    properties[key] = next;
  }
  return { ...root, properties };
}

/** True when `installPlugin` rejected because a staged `previewId` expired or was removed. */
export function isExpiredPreviewError(error: unknown): boolean {
  return error instanceof Error && EXPIRED_PREVIEW_PATTERN.test(error.message);
}

/** Returns a still-valid cached catalog install preview, or null if missing, stale, or mismatched. */
export function getCachedCatalogPreview(
  pluginId: string,
  entry: MarketplaceCatalogEntry | null,
): PluginInstallPreview | null {
  const record = previewCache.get(pluginId);
  if (!record) return null;
  if (!isFreshRecord(record, entry)) {
    previewCache.delete(pluginId);
    return null;
  }
  return record.preview;
}

/** Reads an already-cached installed `PluginDetail` from the shared renderer query cache. */
export function getCachedPluginDetail(pluginId: string): PluginDetail | null {
  return queryClient.getQueryData<PluginDetail>(serviceListKeys.plugin(pluginId)) ?? null;
}

/**
 * Fetches a catalog install preview, reusing a valid staged preview when available and
 * deduplicating concurrent requests for the same plugin.
 */
export function fetchCatalogPreview(
  pluginId: string,
  entry: MarketplaceCatalogEntry | null,
  options?: { bypassCache?: boolean },
): Promise<PluginInstallPreview> {
  if (!options?.bypassCache) {
    const cached = getCachedCatalogPreview(pluginId, entry);
    if (cached) return Promise.resolve(cached);
    const pending = inFlightPreviews.get(pluginId);
    if (pending) return pending;
  }
  const versionKey = versionKeyOf(entry);
  const epoch = currentServiceEpoch();
  const request = serviceApi()
    .previewPlugin({ kind: 'catalog', id: pluginId })
    .then((raw) => {
      const preview = asInstallPreview(raw);
      if (
        preview.source.kind === 'catalog' &&
        Date.parse(preview.expiresAt) > Date.now() + PREVIEW_TTL_BUFFER_MS
      ) {
        previewCache.set(pluginId, { preview, versionKey, epoch });
      }
      return preview;
    })
    .finally(() => {
      if (inFlightPreviews.get(pluginId) === request) inFlightPreviews.delete(pluginId);
    });
  inFlightPreviews.set(pluginId, request);
  return request;
}

/** Drops any cached or in-flight preview for `pluginId` (e.g. after install consumes it or retry). */
export function evictCatalogPreview(pluginId: string): void {
  previewCache.delete(pluginId);
  inFlightPreviews.delete(pluginId);
}

/** Clears all cached catalog previews. */
export function clearCatalogPreviewCache(): void {
  previewCache.clear();
  inFlightPreviews.clear();
}

import.meta.hot?.dispose(() => clearCatalogPreviewCache());
