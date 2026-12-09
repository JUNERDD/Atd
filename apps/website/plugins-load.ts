import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isAgentReservedName, isPluginName, normalizePlugin } from '@atd/plugin-kit';
import { createNodeFs } from '@atd/plugin-kit/node';
import { Value } from 'typebox/value';
import {
  clearMarketplaceIconCache,
  derivePrerequisites,
  deriveSettings,
  deriveSetupKind,
  deriveTrust,
  marketplaceIconsPath,
  minAtdRelease,
  resolveMarketplaceIcon,
} from './plugins-derive.ts';
import { packPluginBundle, type PackedPluginTarball } from './plugins-pack.ts';
import { derivePlaces } from './plugins-places.ts';
import { deriveThemes, themePreviewCss } from './plugins-themes.ts';
import {
  buildReviewSummary,
  failPlugin,
  layerOf,
  readPluginMarket,
  splitOverviewParagraphs,
  validateAtdBundle,
  validateThemeDefinition,
} from './plugins-validate.ts';
import {
  PluginCatalogSchema,
  type PluginCatalog,
  type PluginDemos,
  type PluginDetail,
  type PluginEntry,
} from './src/content/plugins-schema.ts';
import { htmlLang, type Lang } from './src/i18n/routes.ts';

/** Where curated official plugins live: one folder per slug with `market.yaml` and `bundle/`. */
export const pluginsDir = 'plugins';

/** Slug alphabet matching `src/i18n/routes.ts` and avoiding dots under Vercel `cleanUrls`. */
const PLUGIN_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function assertPluginSlug(slug: string): void {
  if (!isPluginName(slug)) failPlugin(slug, 'folder name is not a valid Atd plugin name.');
  if (isAgentReservedName(slug)) {
    failPlugin(slug, 'folder name uses the reserved agent-app prefix.');
  }
  if (!PLUGIN_SLUG.test(slug)) {
    failPlugin(slug, 'slug must use lowercase letters, digits, and single hyphens (no dots).');
  }
}

const bySlug = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function pluginFolders(root: string): string[] {
  const dir = join(root, pluginsDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort(bySlug);
}

/** Synchronous slug listing for `src/routes.ts`, ordered by `market.yaml` `order`. */
export function listPluginSlugs(root: string): { slug: string }[] {
  return pluginFolders(root)
    .map((slug) => {
      assertPluginSlug(slug);
      const market = readPluginMarket(join(root, pluginsDir, slug, 'market.yaml'), slug);
      return { slug, order: market.order };
    })
    .sort((a, b) => a.order - b.order || bySlug(a.slug, b.slug))
    .map(({ slug }) => ({ slug }));
}

export interface LoadedPlugins {
  entries: PluginEntry[];
  details: Map<string, PluginDetail>;
  demos: PluginDemos;
  /** The theme previews' stylesheet (`virtual:atd-plugin-themes.css`). */
  themeCss: string;
  tarballs: Map<string, PackedPluginTarball>;
  catalog: PluginCatalog;
}

export interface LoadPluginsOptions {
  /**
   * Whether the catalog must be complete: exactly one featured plugin. The build sets it; the dev
   * server reports a missing or extra featured plugin as a warning, so a catalog still being
   * filled in renders without its featured card instead of failing every page.
   */
  complete: boolean;
  warn?: (message: string) => void;
}

async function loadPlugin(root: string, slug: string, watch: (file: string) => void) {
  assertPluginSlug(slug);
  const pluginRoot = join(root, pluginsDir, slug);
  const marketPath = join(pluginRoot, 'market.yaml');
  watch(marketPath);
  const market = readPluginMarket(marketPath, slug);

  const bundleDir = join(pluginRoot, 'bundle');
  if (!existsSync(bundleDir)) failPlugin(slug, 'is missing its bundle/ directory.');
  const normalized = await normalizePlugin(createNodeFs(bundleDir), { fallbackName: slug });
  if (normalized.format !== 'agent-plugins') {
    failPlugin(slug, `must use Agent Plugins 1.0 format (got ${normalized.format}).`);
  }
  if (normalized.manifest.name !== slug) {
    failPlugin(slug, `manifest.name "${normalized.manifest.name}" must match folder "${slug}".`);
  }
  const version = normalized.manifest.version?.trim() ?? '';
  if (!version) failPlugin(slug, 'plugin.json must specify a non-empty version.');
  const problems = normalized.diagnostics.filter(
    (diag) => diag.level === 'error' || diag.level === 'warning',
  );
  if (problems.length > 0) {
    failPlugin(slug, `bundle diagnostics failed: ${problems.map((d) => d.message).join('; ')}`);
  }
  for (const component of normalized.components) {
    if (component.kind === 'theme') {
      validateThemeDefinition(slug, component.name, component.definition);
    }
  }
  validateAtdBundle(slug, normalized, bundleDir);
  const themes = deriveThemes(slug, normalized);
  for (const lang of ['en', 'zh'] as const) {
    if (!market[lang].demo && themes.length === 0) {
      failPlugin(slug, `market.yaml ${lang}.demo is required for a plugin without a theme.`);
    }
  }

  const packed = packPluginBundle(slug, bundleDir);
  for (const file of packed.files) watch(join(bundleDir, file));

  const review = buildReviewSummary(normalized);
  const places = derivePlaces(normalized);
  const engines = { atd: normalized.atd?.engines?.atd ?? '^1.0.0' };
  const updatedLabel = (lang: Lang) =>
    new Intl.DateTimeFormat(htmlLang[lang], { dateStyle: 'long', timeZone: 'UTC' }).format(
      new Date(`${market.updated}T00:00:00Z`),
    );
  const hubCopy = (lang: Lang) => ({
    title: market[lang].title,
    tagline: market[lang].tagline,
    summary: market[lang].summary,
    updatedLabel: updatedLabel(lang),
  });
  const detailCopy = (lang: Lang) => ({
    overview: splitOverviewParagraphs(market[lang].overview),
    uses: market[lang].uses,
    demo: market[lang].demo ?? null,
  });

  const setupKind = deriveSetupKind(normalized, market.authMode);
  const icon = resolveMarketplaceIcon(root, slug, market.icon);
  const prerequisites = derivePrerequisites(normalized);
  const authOptional = market.authMode === 'optional-oauth' ? true : undefined;

  const entry: PluginEntry = {
    slug,
    version,
    order: market.order,
    updated: market.updated,
    category: market.category,
    featured: market.featured === true,
    shelfFeatured: market.shelfFeatured === true,
    setupKind,
    icon,
    layer: layerOf(normalized),
    engines,
    minAtd: minAtdRelease(slug, engines.atd),
    tarball: packed.tarballPath,
    integrity: packed.integrity,
    bytes: packed.bytes,
    places: places.map((place) => place.id),
    trust: deriveTrust(review),
    themes: themes.map(({ id, name, title }) => ({ id, name, title })),
    copy: { en: hubCopy('en'), zh: hubCopy('zh') },
  };
  const detail: PluginDetail = {
    slug,
    license: normalized.manifest.license ?? null,
    repository: normalized.manifest.repository ?? null,
    keywords: normalized.manifest.keywords ?? [],
    review,
    places,
    settings: deriveSettings(normalized),
    copy: { en: detailCopy('en'), zh: detailCopy('zh') },
  };
  return { entry, detail, packed, themes, authOptional, prerequisites };
}

/**
 * Loads, validates, derives, and deterministically packs every curated plugin under
 * `apps/website/plugins/<slug>/`. Fails on any schema error, bundle diagnostic, theme validation
 * failure, missing demo, duplicate order or slug mismatch.
 */
export async function loadPlugins(
  root: string,
  watch: (file: string) => void,
  options: LoadPluginsOptions = { complete: true },
): Promise<LoadedPlugins> {
  clearMarketplaceIconCache();
  const iconsManifest = marketplaceIconsPath(root);
  if (existsSync(iconsManifest)) watch(iconsManifest);

  const records = await Promise.all(
    pluginFolders(root).map((slug) => loadPlugin(root, slug, watch)),
  );
  records.sort((a, b) => a.entry.order - b.entry.order || bySlug(a.entry.slug, b.entry.slug));
  records.forEach((record, index) => {
    const previous = records[index - 1];
    if (previous && previous.entry.order === record.entry.order) {
      failPlugin(
        record.entry.slug,
        `shares order ${record.entry.order} with "${previous.entry.slug}".`,
      );
    }
  });
  const featured = records.filter((record) => record.entry.featured).map((r) => r.entry.slug);
  if (records.length > 0 && featured.length !== 1) {
    const message = `Plugins: exactly one market.yaml must set featured: true (found ${featured.length}${featured.length ? `: ${featured.join(', ')}` : ''}).`;
    if (options.complete || featured.length > 1) throw new Error(message);
    options.warn?.(message);
  }

  const entries = records.map((record) => record.entry);
  const details = new Map(records.map((record) => [record.entry.slug, record.detail]));
  const demos: PluginDemos = Object.fromEntries(
    records.map(({ detail }) => [
      detail.slug,
      { en: detail.copy.en.demo, zh: detail.copy.zh.demo },
    ]),
  );
  const generatedAt = entries.reduce(
    (latest, entry) => (entry.updated > latest ? entry.updated : latest),
    entries[0]?.updated ?? new Date().toISOString().slice(0, 10),
  );
  const catalog: PluginCatalog = {
    version: 1,
    generatedAt,
    plugins: records.map(({ entry, authOptional, prerequisites }) => ({
      id: entry.slug,
      version: entry.version,
      updated: entry.updated,
      tarball: entry.tarball,
      integrity: entry.integrity,
      bytes: entry.bytes,
      engines: entry.engines,
      layer: entry.layer,
      category: entry.category,
      title: { en: entry.copy.en.title, zh: entry.copy.zh.title },
      tagline: { en: entry.copy.en.tagline, zh: entry.copy.zh.tagline },
      summary: { en: entry.copy.en.summary, zh: entry.copy.zh.summary },
      icon: entry.icon,
      setupKind: entry.setupKind,
      featured: entry.featured || entry.shelfFeatured,
      ...(authOptional ? { authOptional } : {}),
      ...(prerequisites ? { prerequisites } : {}),
    })),
  };
  if (!Value.Check(PluginCatalogSchema, catalog)) {
    const issue = [...Value.Errors(PluginCatalogSchema, catalog)][0];
    throw new Error(
      `Generated catalog.json is invalid: ${issue ? `${issue.instancePath || '/'} ${issue.message}` : 'unknown error'}.`,
    );
  }
  return {
    entries,
    details,
    demos,
    themeCss: themePreviewCss(records.flatMap((record) => record.themes)),
    tarballs: new Map(records.map((record) => [record.packed.tarballPath, record.packed])),
    catalog,
  };
}
