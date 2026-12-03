/**
 * Writes one prerendered page per route into `dist`, alongside the static `404.html`, sitemap,
 * RSS feeds, `robots.txt`, and `llms.txt` / `llms-full.txt`. The client build's `index.html` is the
 * template; the server bundle in `dist-ssr` renders each page's markup and head and is removed
 * afterward so it never ships with the site.
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { DocContent } from '../src/content/docs-schema.ts';
import type * as ServerEntry from '../src/entry-server.tsx';
import { feedPath } from '../src/head.ts';
import { docSlugOf, LANGS, type Page } from '../src/i18n/routes.ts';
import { fetchGitHubStars, GITHUB_STARS_FALLBACK } from '../src/lib/github-stars.ts';
import { buildLlmsFullTxt, buildLlmsTxt } from './llms-outputs.ts';
import { buildRobotsTxt, buildRssFeedXml, buildSitemapXml } from './seo-outputs.ts';

type Entry = typeof ServerEntry;

const dist = new URL('../dist/', import.meta.url);
const serverDir = new URL('../dist-ssr/', import.meta.url);
const HTML_OPEN = '<html lang="en">';
const HEAD_MARK = '<!--app-head-->';
const APP_MARK = '<!--app-html-->';
const BODY_CLOSE = '</body>';
const CLOUDFLARE_WEB_ANALYTICS_TOKEN = 'f4cd11a22cbe46f2a97edb78d28184c1';

function isEntry(value: unknown): value is Entry {
  return (
    typeof value === 'object' &&
    value !== null &&
    'render' in value &&
    typeof value.render === 'function' &&
    'routes' in value &&
    Array.isArray(value.routes) &&
    'posts' in value &&
    Array.isArray(value.posts) &&
    'docs' in value &&
    Array.isArray(value.docs) &&
    'loadDoc' in value &&
    typeof value.loadDoc === 'function'
  );
}

/**
 * The production origin for canonical, sitemap, RSS and Open Graph URLs. Vercel builds know the
 * project's production domain; `SITE_URL` overrides it, and local builds fall back to preview.
 */
function siteUrl(): string {
  const explicit = process.env.SITE_URL;
  if (explicit) return explicit.replace(/\/+$/, '');
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return vercel ? `https://${vercel}` : 'http://127.0.0.1:4180';
}

/** Preloads the dot-matrix display font, which the hero's first paint depends on. */
async function fontPreload(): Promise<string> {
  const assets = await readdir(new URL('assets/', dist));
  const font = assets.find((name) => /^doto-latin-wght-normal-.+\.woff2$/.test(name));
  if (!font) throw new Error('The Doto Latin font is missing from dist/assets.');
  return `\n    <link rel="preload" href="/assets/${font}" as="font" type="font/woff2" crossorigin />`;
}

const entry: unknown = await import(new URL('entry-server.js', serverDir).href);
if (!isEntry(entry)) {
  throw new Error('dist-ssr/entry-server.js must export render, routes, posts, docs, and loadDoc.');
}
const serverEntry: Entry = entry;

/** Each doc's body, loaded once for both languages' pages and for `llms-full.txt`. */
const docBodies = new Map<string, DocContent>();
async function docBodyOf(page: Page): Promise<DocContent | undefined> {
  const slug = docSlugOf(page);
  if (slug === null) return undefined;
  const loaded = docBodies.get(slug);
  if (loaded) return loaded;
  const loading = serverEntry.loadDoc(slug);
  if (!loading) throw new Error(`The server bundle has no body for docs/${slug}.`);
  const body = await loading;
  docBodies.set(slug, body);
  return body;
}

const template = await readFile(new URL('index.html', dist), 'utf8');
for (const mark of [HTML_OPEN, HEAD_MARK, APP_MARK]) {
  if (!template.includes(mark)) throw new Error(`The page template lost its ${mark} marker.`);
}
const origin = siteUrl();
const preload = await fontPreload();
const initialStars =
  (await fetchGitHubStars({ token: process.env.GITHUB_TOKEN })) ?? GITHUB_STARS_FALLBACK;
console.log(`stars snapshot: ${initialStars}`);

const analytics =
  process.env.VERCEL_ENV === 'production'
    ? `\n    <script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${CLOUDFLARE_WEB_ANALYTICS_TOKEN}"}'></script>`
    : '';

const renderDocument = (rendered: ReturnType<Entry['render']>) =>
  template
    .replace(HTML_OPEN, `<html ${rendered.htmlAttrs}>`)
    .replace(HEAD_MARK, rendered.head + preload)
    .replace(APP_MARK, rendered.html)
    .replace(BODY_CLOSE, `${analytics}\n  ${BODY_CLOSE}`);

for (const route of entry.routes) {
  const page = entry.render(
    route.lang,
    origin,
    route.page,
    initialStars,
    await docBodyOf(route.page),
  );
  const dir = new URL(route.dir, dist);
  await mkdir(dir, { recursive: true });
  await writeFile(new URL('index.html', dir), renderDocument(page));
  console.log(`prerendered ${route.lang} → dist/${route.dir === './' ? '' : route.dir}index.html`);
}

// Static fallback served by Vercel (and Vite preview) with HTTP 404 when no route matches.
await writeFile(
  new URL('404.html', dist),
  renderDocument(entry.render('en', origin, 'not-found', initialStars)),
);
console.log('prerendered en → dist/404.html');

const indexedRoutes = entry.routes.filter((route) => route.indexable);
await writeFile(
  new URL('sitemap.xml', dist),
  buildSitemapXml(origin, indexedRoutes, entry.posts, entry.docs),
);
await writeFile(new URL('robots.txt', dist), buildRobotsTxt(origin));
for (const lang of LANGS) {
  const target = feedPath(lang).slice(1);
  await mkdir(new URL(target.includes('/') ? `${lang}/` : './', dist), { recursive: true });
  await writeFile(new URL(target, dist), buildRssFeedXml(origin, lang, entry.posts));
}
await writeFile(new URL('llms.txt', dist), buildLlmsTxt(origin, entry.posts, entry.docs));
await writeFile(
  new URL('llms-full.txt', dist),
  buildLlmsFullTxt(origin, entry.posts, entry.docs, docBodies),
);

// `public/cases/README.md` guides maintainers adding recordings; it is not part of the site.
await rm(new URL('cases/README.md', dist), { force: true });
await rm(serverDir, { recursive: true, force: true });
