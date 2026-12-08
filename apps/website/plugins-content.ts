import { join, sep } from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';
import { loadPlugins, pluginsDir, type LoadedPlugins } from './plugins-load.ts';
import { pluginSearchRecords } from './plugins-search-index.ts';
import { isLang, LANGS, pagePath } from './src/i18n/routes.ts';

export { listPluginSlugs, loadPlugins, pluginsDir } from './plugins-load.ts';

const indexId = 'virtual:atd-plugins';
const detailPrefix = 'virtual:atd-plugin/';
const searchPrefix = 'virtual:atd-plugins-search/';
const demosId = 'virtual:atd-plugin-demos';
const demosPrefix = 'virtual:atd-plugin-demos/';
/** A stylesheet: its id ends in `.css`, so Vite's CSS pipeline takes what `load` returns. */
const themesId = 'virtual:atd-plugin-themes.css';
const INITIAL_DEMO_LIMIT = 24;

const isVirtual = (id: string) =>
  id === indexId ||
  id === demosId ||
  id.startsWith(demosPrefix) ||
  id.split('?')[0] === themesId ||
  id.startsWith(detailPrefix) ||
  id.startsWith(searchPrefix);

function initialDemos(
  entries: LoadedPlugins['entries'],
  demos: LoadedPlugins['demos'],
): LoadedPlugins['demos'] {
  const slugs = new Set<string>();
  for (const entry of entries) {
    if (entry.featured || entry.shelfFeatured) slugs.add(entry.slug);
  }
  for (const entry of entries.slice(0, INITIAL_DEMO_LIMIT + 1)) {
    slugs.add(entry.slug);
  }
  return Object.fromEntries(Object.entries(demos).filter(([slug]) => slugs.has(slug)));
}

function indexModule(entries: LoadedPlugins['entries']): string {
  const loaders = entries
    .map(
      (entry) =>
        `  ${JSON.stringify(entry.slug)}: () => import(${JSON.stringify(detailPrefix + entry.slug)}),`,
    )
    .join('\n');
  const searchLoaders = LANGS.map(
    (lang) => `  ${lang}: () => import(${JSON.stringify(searchPrefix + lang)}),`,
  ).join('\n');
  const demoLoaders = LANGS.map(
    (lang) => `  ${lang}: () => import(${JSON.stringify(demosPrefix + lang)}),`,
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
    `const demoLoaders = {\n${demoLoaders}\n};`,
    'export function loadPluginDemos(lang) {',
    '  return demoLoaders[lang]().then((module) => module.default);',
    '}',
  ].join('\n');
}

/**
 * Serves curated plugins via virtual modules (`virtual:atd-plugins`, `virtual:atd-plugin/<slug>`,
 * `virtual:atd-plugins-search/<lang>`, `virtual:atd-plugin-demos` and the theme previews'
 * `virtual:atd-plugin-themes.css`) and serves `/plugins/catalog.json` and
 * `/plugins/packages/<id>-<hash>.tgz` live on the Vite dev server.
 */
export function pluginsContent(): Plugin {
  let config: ResolvedConfig;
  // One load serves every virtual module until a plugin file changes (dev) or the build ends.
  let cached: Promise<{ loaded: LoadedPlugins; files: string[] }> | null = null;
  const loadAll = () => {
    cached ??= (async () => {
      const files: string[] = [];
      const loaded = await loadPlugins(config.root, (file) => files.push(file), {
        complete: config.command === 'build',
        warn: (message) => config.logger.warn(message),
      });
      return { loaded, files };
    })();
    return cached;
  };
  return {
    name: 'atd-plugins-content',
    configResolved(resolved) {
      config = resolved;
    },
    resolveId(id) {
      if (isVirtual(id)) return `\0${id}`;
    },
    configureServer(server) {
      const watched = join(config.root, pluginsDir);
      const refresh = (file: string) => {
        if (!file.startsWith(watched + sep)) return;
        cached = null;
        for (const [id, module] of server.moduleGraph.idToModuleMap) {
          if (id.startsWith('\0') && isVirtual(id.slice(1))) {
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
        void loadAll()
          .then(({ loaded }) => {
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
      if (!id.startsWith('\0') || !isVirtual(id.slice(1))) return;
      const { loaded, files } = await loadAll();
      for (const file of files) this.addWatchFile(file);
      const virtualId = id.slice(1);
      if (virtualId === indexId) return indexModule(loaded.entries);
      if (virtualId === demosId) {
        return `export const demos = ${JSON.stringify(initialDemos(loaded.entries, loaded.demos))};`;
      }
      if (virtualId.startsWith(demosPrefix)) {
        const lang = virtualId.slice(demosPrefix.length);
        if (!isLang(lang)) throw new Error(`No plugin demos for language ${lang}.`);
        const localized = Object.fromEntries(
          Object.entries(loaded.demos).map(([slug, pair]) => [slug, pair[lang]]),
        );
        return `export default ${JSON.stringify(localized)};`;
      }
      if (virtualId.split('?')[0] === themesId) return loaded.themeCss;
      if (virtualId.startsWith(searchPrefix)) {
        const lang = virtualId.slice(searchPrefix.length);
        if (!isLang(lang)) throw new Error(`No plugins search for language ${lang}.`);
        const records = pluginSearchRecords(loaded.entries, loaded.details, lang);
        return `export default ${JSON.stringify(records)};`;
      }
      const slug = virtualId.slice(detailPrefix.length);
      const detail = loaded.details.get(slug);
      if (!detail) throw new Error(`No plugin ${slug} (${pagePath('en', `plugins/${slug}`)}).`);
      return `export default ${JSON.stringify(detail)};`;
    },
  };
}
