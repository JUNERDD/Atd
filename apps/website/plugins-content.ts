import { existsSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { isAgentReservedName, isPluginName, normalizePlugin } from '@atd/plugin-kit';
import { createNodeFs } from '@atd/plugin-kit/node';
import { Value } from 'typebox/value';
import type { Plugin, ResolvedConfig } from 'vite';
import { packPluginBundle, type PackedPluginTarball } from './plugins-pack.ts';
import { pluginSearchRecords } from './plugins-search-index.ts';
import {
  buildReviewSummary,
  failPlugin,
  layerOf,
  readPluginMarket,
  splitOverviewParagraphs,
  validateThemeDefinition,
} from './plugins-validate.ts';
import {
  PluginCatalogSchema,
  type PluginCatalog,
  type PluginDetail,
  type PluginEntry,
} from './src/content/plugins-schema.ts';
import { htmlLang, isLang, LANGS, pagePath, type Lang } from './src/i18n/routes.ts';

const indexId = 'virtual:atd-plugins';
const detailPrefix = 'virtual:atd-plugin/';
const searchPrefix = 'virtual:atd-plugins-search/';

/** Where curated official plugins live: one folder per slug with `market.yaml` and `bundle/`. */
export const pluginsDir = 'plugins';

/** Slug alphabet matching `src/i18n/routes.ts` and avoiding dots under Vercel `cleanUrls`. */
const PLUGIN_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function assertPluginSlug(slug: string): void {
  if (!isPluginName(slug)) failPlugin(slug, 'folder name is not a valid Atd plugin name.');
  if (isAgentReservedName(slug))
    failPlugin(slug, 'folder name uses the reserved agent-app prefix.');
  if (!PLUGIN_SLUG.test(slug)) {
    failPlugin(slug, 'slug must use lowercase letters, digits, and single hyphens (no dots).');
  }
}

/** Synchronous slug listing for `src/routes.ts`, ordered by `market.yaml` `order`. */
export function listPluginSlugs(root: string): { slug: string }[] {
  const dir = join(root, pluginsDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const slug = entry.name;
      assertPluginSlug(slug);
      const market = readPluginMarket(join(dir, slug, 'market.yaml'), slug);
      return { slug, order: market.order };
    })
    .sort((a, b) => a.order - b.order || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .map(({ slug }) => ({ slug }));
}

export interface LoadedPlugins {
  entries: PluginEntry[];
  details: Map<string, PluginDetail>;
  tarballs: Map<string, PackedPluginTarball>;
  catalog: PluginCatalog;
}

/**
 * Loads, validates, normalizes, and deterministically packs every curated plugin under
 * `apps/website/plugins/<slug>/`. Fails the build on any schema error, bundle diagnostic,
 * theme validation failure, or slug mismatch.
 */
export async function loadPlugins(
  root: string,
  watch: (file: string) => void,
): Promise<LoadedPlugins> {
  const dir = join(root, pluginsDir);
  if (!existsSync(dir)) {
    return {
      entries: [],
      details: new Map(),
      tarballs: new Map(),
      catalog: { version: 1, generatedAt: new Date().toISOString().slice(0, 10), plugins: [] },
    };
  }

  const slugs = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const records = await Promise.all(
    slugs.map(async (slug) => {
      assertPluginSlug(slug);
      const pluginRoot = join(dir, slug);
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
        failPlugin(
          slug,
          `manifest.name "${normalized.manifest.name}" must match folder "${slug}".`,
        );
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

      const packed = packPluginBundle(slug, bundleDir);
      for (const file of packed.files) watch(join(bundleDir, file));

      const layer = layerOf(normalized);
      const review = buildReviewSummary(normalized);
      const engines = { atd: normalized.atd?.engines?.atd ?? '^1.0.0' };
      const formatDate = (lang: Lang) =>
        new Intl.DateTimeFormat(htmlLang[lang], {
          dateStyle: 'long',
          timeZone: 'UTC',
        }).format(new Date(`${market.updated}T00:00:00Z`));

      const entry: PluginEntry = {
        slug,
        version,
        order: market.order,
        updated: market.updated,
        category: market.category,
        layer,
        engines,
        tarball: packed.tarballPath,
        integrity: packed.integrity,
        bytes: packed.bytes,
        componentCounts: review.counts,
        hasRuntime: review.runtime !== null,
        copy: {
          en: {
            title: market.en.title,
            summary: market.en.summary,
            updatedLabel: formatDate('en'),
          },
          zh: {
            title: market.zh.title,
            summary: market.zh.summary,
            updatedLabel: formatDate('zh'),
          },
        },
      };
      const detail: PluginDetail = {
        slug,
        license: normalized.manifest.license ?? null,
        repository: normalized.manifest.repository ?? null,
        keywords: normalized.manifest.keywords ?? [],
        review,
        copy: {
          en: {
            overview: splitOverviewParagraphs(market.en.overview),
            highlights: market.en.highlights,
          },
          zh: {
            overview: splitOverviewParagraphs(market.zh.overview),
            highlights: market.zh.highlights,
          },
        },
      };
      return { entry, detail, packed };
    }),
  );

  records.sort(
    (a, b) =>
      a.entry.order - b.entry.order ||
      (a.entry.slug < b.entry.slug ? -1 : a.entry.slug > b.entry.slug ? 1 : 0),
  );
  records.forEach((record, index) => {
    const previous = records[index - 1];
    if (previous && previous.entry.order === record.entry.order) {
      failPlugin(
        record.entry.slug,
        `shares order ${record.entry.order} with "${previous.entry.slug}".`,
      );
    }
  });

  const entries = records.map((record) => record.entry);
  const details = new Map(records.map((record) => [record.entry.slug, record.detail]));
  const tarballs = new Map(records.map((record) => [record.packed.tarballPath, record.packed]));
  const generatedAt = entries.reduce(
    (latest, entry) => (entry.updated > latest ? entry.updated : latest),
    entries[0]?.updated ?? new Date().toISOString().slice(0, 10),
  );
  const catalog: PluginCatalog = {
    version: 1,
    generatedAt,
    plugins: entries.map((entry) => ({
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
      summary: { en: entry.copy.en.summary, zh: entry.copy.zh.summary },
    })),
  };
  if (!Value.Check(PluginCatalogSchema, catalog)) {
    const issue = [...Value.Errors(PluginCatalogSchema, catalog)][0];
    throw new Error(
      `Generated catalog.json is invalid: ${issue ? `${issue.instancePath || '/'} ${issue.message}` : 'unknown error'}.`,
    );
  }
  return { entries, details, tarballs, catalog };
}

function indexModule(entries: readonly PluginEntry[]): string {
  const loaders = entries
    .map(
      (entry) =>
        `  ${JSON.stringify(entry.slug)}: () => import(${JSON.stringify(detailPrefix + entry.slug)}),`,
    )
    .join('\n');
  const searchLoaders = LANGS.map(
    (lang) => `  ${lang}: () => import(${JSON.stringify(searchPrefix + lang)}),`,
  ).join('\n');
  return [
    `export const plugins = ${JSON.stringify(entries)};`,
    `const loaders = {\n${loaders}\n};`,
    'export function loadPlugin(slug) {',
    '  if (!Object.hasOwn(loaders, slug)) return undefined;',
    '  return loaders[slug]().then((module) => module.default);',
    '}',
    `const searchLoaders = {\n${searchLoaders}\n};`,
    'export function loadPluginsSearch(lang) {',
    '  return searchLoaders[lang]().then((module) => module.default);',
    '}',
  ].join('\n');
}

/**
 * Serves curated plugins via virtual modules (`virtual:atd-plugins`, `virtual:atd-plugin/<slug>`,
 * `virtual:atd-plugins-search/<lang>`) and serves `/plugins/catalog.json` and
 * `/plugins/packages/<id>-<hash>.tgz` live on the Vite dev server.
 */
export function pluginsContent(): Plugin {
  let config: ResolvedConfig;
  let cached: Promise<LoadedPlugins> | null = null;
  const load = (watch: (file: string) => void) => loadPlugins(config.root, watch);
  const devData = () => {
    cached ??= load(() => {});
    return cached;
  };
  return {
    name: 'atd-plugins-content',
    configResolved(resolved) {
      config = resolved;
    },
    resolveId(id) {
      if (id === indexId || id.startsWith(detailPrefix) || id.startsWith(searchPrefix)) {
        return `\0${id}`;
      }
    },
    configureServer(server) {
      const watched = join(config.root, pluginsDir);
      const refresh = (file: string) => {
        if (!file.startsWith(watched + sep)) return;
        cached = null;
        for (const [id, module] of server.moduleGraph.idToModuleMap) {
          if (
            [indexId, detailPrefix, searchPrefix].some((prefix) => id.startsWith(`\0${prefix}`))
          ) {
            server.moduleGraph.invalidateModule(module);
          }
        }
        server.ws.send({ type: 'full-reload' });
      };
      server.watcher.on('add', refresh);
      server.watcher.on('change', refresh);
      server.watcher.on('unlink', refresh);
      server.middlewares.use((request, response, next) => {
        const pathname = request.url?.split('?')[0];
        if (pathname !== '/plugins/catalog.json' && !pathname?.startsWith('/plugins/packages/')) {
          next();
          return;
        }
        void devData()
          .then((loaded) => {
            if (pathname === '/plugins/catalog.json') {
              response.setHeader('Content-Type', 'application/json; charset=utf-8');
              response.setHeader('Cache-Control', 'no-store');
              const body = `${JSON.stringify(loaded.catalog, null, 2)}\n`;
              response.end(request.method === 'HEAD' ? undefined : body);
              return;
            }
            const packed = loaded.tarballs.get(pathname);
            if (!packed) {
              response.statusCode = 404;
              response.end('Not Found');
              return;
            }
            response.setHeader('Content-Type', 'application/gzip');
            response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            response.setHeader('Content-Length', String(packed.bytes));
            response.end(request.method === 'HEAD' ? undefined : packed.data);
          })
          .catch(next);
      });
    },
    async load(id) {
      if (id === `\0${indexId}`) {
        const loaded = await load((file) => this.addWatchFile(file));
        return indexModule(loaded.entries);
      }
      if (id.startsWith(`\0${searchPrefix}`)) {
        const lang = id.slice(`\0${searchPrefix}`.length);
        if (!isLang(lang)) throw new Error(`No plugins search for language ${lang}.`);
        const loaded = await load((file) => this.addWatchFile(file));
        return `export default ${JSON.stringify(pluginSearchRecords(loaded.entries, loaded.details, lang))};`;
      }
      if (!id.startsWith(`\0${detailPrefix}`)) return;
      const slug = id.slice(`\0${detailPrefix}`.length);
      const loaded = await load((file) => this.addWatchFile(file));
      const detail = loaded.details.get(slug);
      if (!detail) throw new Error(`No plugin ${slug} (${pagePath('en', `plugins/${slug}`)}).`);
      return `export default ${JSON.stringify(detail)};`;
    },
  };
}
