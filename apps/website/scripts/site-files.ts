/**
 * Finishes the prerendered site in `dist/client` once React Router has written every page: moves
 * the missing page to the static `404.html`, removes what must not ship (the server bundle and
 * the router's SPA fallback), and writes the sitemap, RSS feeds, `robots.txt`, and `llms.txt` /
 * `llms-full.txt` from the same validated content the pages were built from.
 */
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { loadPosts } from '../blog-content.ts';
import { loadDocs } from '../docs-content.ts';
import { loadPlugins } from '../plugins-content.ts';
import { feedPath } from '../src/head.ts';
import { htmlLang, LANGS, pagePath, sitePages } from '../src/i18n/routes.ts';
import { siteUrl } from '../src/lib/site-facts.server.ts';
import { buildLlmsFullTxt, buildLlmsTxt } from './llms-outputs.ts';
import { buildRobotsTxt, buildRssFeedXml, buildSitemapXml } from './seo-outputs.ts';

/** The address React Router prerenders the missing page at (react-router.config.ts). */
export const NOT_FOUND_PATH = '/404';

/** Writes `contents` to `path` under `dir`, making its folder first. */
async function write(dir: string, path: string, contents: string | Uint8Array) {
  const target = join(dir, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, contents);
}

/** `root` is the website's folder; `buildDirectory` holds React Router's `client` and `server`. */
export async function writeSiteFiles(root: string, buildDirectory: string): Promise<void> {
  const client = join(buildDirectory, 'client');

  // Vercel (and `vite preview`) answer every unmatched address with this page and a 404 status.
  const notFound = join(client, NOT_FOUND_PATH.slice(1));
  await rename(join(notFound, 'index.html'), `${notFound}.html`);
  await rm(notFound, { recursive: true });
  await rm(`${notFound}.data`, { force: true });
  await rm(join(client, '__spa-fallback.html'), { force: true });
  await rm(join(buildDirectory, 'server'), { recursive: true, force: true });

  const publicDir = join(root, 'public');
  const ignoreWatch = () => {};
  const posts = loadPosts(root, publicDir, ignoreWatch);
  const { entries: docs, contents } = loadDocs(root, publicDir, ignoreWatch);
  const {
    entries: plugins,
    details: pluginDetails,
    tarballs,
    catalog,
  } = await loadPlugins(root, ignoreWatch);

  await write(client, 'plugins/catalog.json', `${JSON.stringify(catalog, null, 2)}\n`);
  for (const [tarballPath, packed] of tarballs) {
    await write(client, tarballPath.slice(1), packed.data);
  }

  const origin = siteUrl();
  const indexedRoutes = sitePages(posts, docs, plugins)
    .filter((page) => page !== 'debug')
    .flatMap((page) =>
      LANGS.map((lang) => ({ lang, page, path: pagePath(lang, page), hreflang: htmlLang[lang] })),
    );

  await write(client, 'sitemap.xml', buildSitemapXml(origin, indexedRoutes, posts, docs, plugins));
  await write(client, 'robots.txt', buildRobotsTxt(origin));
  for (const lang of LANGS)
    await write(client, feedPath(lang).slice(1), buildRssFeedXml(origin, lang, posts));
  await write(client, 'llms.txt', buildLlmsTxt(origin, posts, docs, plugins));
  await write(
    client,
    'llms-full.txt',
    buildLlmsFullTxt(origin, posts, docs, contents, plugins, pluginDetails),
  );
}
