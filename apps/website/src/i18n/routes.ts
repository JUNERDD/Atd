import { FEATURE_SLUGS } from '../content/features/types.ts';
import {
  listingPage,
  pluginListingOf,
  pluginListingPages,
  type ListingEntry,
} from '../content/plugin-listing.ts';

/** The site's languages. Each one is prerendered to its own route; English is the source language. */
export const LANGS = ['en', 'zh'] as const;

/**
 * A page of the site, which is also its path below the language's root: the home page, the
 * capability hub (`features`) and one capability (`features/<slug>`), the questions page (`faq`),
 * the docs' hub (`docs`) and one doc (`docs/<slug>`), the blog's list of posts, one post
 * (`blog/<slug>`), a plugin listing or detail, the privacy policy (`privacy`), diagnostic
 * downloads, or a missing route.
 */
export type Page =
  | 'home'
  | 'features'
  | `features/${string}`
  | 'faq'
  | 'plugins'
  | `plugins/${string}`
  | 'docs'
  | `docs/${string}`
  | 'blog'
  | `blog/${string}`
  | 'privacy'
  | 'debug'
  | 'not-found';

export type Lang = (typeof LANGS)[number];

/** Copy for every language, with one shape: each section keeps its own `Localized` copy object. */
export type Localized<T> = Record<Lang, T>;

/** The `lang` attribute value of each language's page. */
export const htmlLang: Localized<string> = { en: 'en', zh: 'zh-CN' };

export const languageNames: Localized<string> = { en: 'English', zh: '简体中文' };

/** Where each language's page lives. */
export const langPath: Localized<string> = { en: '/', zh: '/zh' };

export function pagePath(lang: Lang, page: Page): string {
  if (page === 'home' || page === 'not-found') return langPath[lang];
  return lang === 'en' ? `/${page}` : `/zh/${page}`;
}

export function pageFromPath(path: string): Page {
  const clean = path.replace(/\/+$/, '') || '/';
  if (clean === '/' || clean === '/index.html' || clean === '/zh' || clean === '/zh/index.html')
    return 'home';
  const listing = pluginListingOf(clean.replace(/^\/(?:zh\/)?/, ''));
  if (listing) return listingPage(listing.shelf, listing.number);
  const page =
    /^\/(?:zh\/)?(debug|faq|privacy|(?:blog|docs|features|plugins)(?:\/[a-z0-9-]+)?)$/.exec(
      clean,
    )?.[1];
  if (page === undefined) return 'not-found';
  if (
    page === 'debug' ||
    page === 'faq' ||
    page === 'privacy' ||
    page === 'blog' ||
    page === 'docs' ||
    page === 'features' ||
    page === 'plugins'
  )
    return page;
  if (page.startsWith('features/')) return `features/${page.slice('features/'.length)}` as const;
  if (page.startsWith('plugins/')) return `plugins/${page.slice('plugins/'.length)}` as const;
  if (page.startsWith('docs/')) return `docs/${page.slice('docs/'.length)}` as const;
  return `blog/${page.slice('blog/'.length)}` as const;
}

/**
 * The page a route renders: `src/routes.ts` gives each page's route its `Page` as its id, and any
 * other id (the root or a layout, when nothing below it matched) reads as the missing page.
 */
export function pageOfRoute(id: string | undefined): Page {
  if (id === 'home' || id === 'not-found') return id;
  return id === undefined ? 'not-found' : pageFromPath(`/${id}`);
}

/**
 * The language of the page at `path`: Chinese under `/zh`, English elsewhere. The missing page is
 * English at every address, as its one prerendered copy (`404.html`) is.
 */
export function langOfPage(page: Page, path: string): Lang {
  return page !== 'not-found' && /^\/zh(?:\/|$)/.test(path) ? 'zh' : 'en';
}

/**
 * Every page of the site for the given posts and docs, in the order the sitemap lists them. The
 * route table (`src/routes.ts`) and the build's crawler files both come from it.
 */
export function sitePages(
  posts: readonly { slug: string }[],
  docs: readonly { slug: string }[],
  plugins: readonly ListingEntry[] = [],
): Page[] {
  return [
    'home',
    'features',
    ...FEATURE_SLUGS.map((slug) => `features/${slug}` as const),
    'faq',
    ...pluginListingPages(plugins),
    ...plugins.map((plugin) => `plugins/${plugin.slug}` as const),
    'docs',
    ...docs.map((doc) => `docs/${doc.slug}` as const),
    'blog',
    ...posts.map((post) => `blog/${post.slug}` as const),
    'privacy',
    'debug',
  ];
}

/** The post a `blog/<slug>` page shows, or `null` for every other page. */
export function postSlugOf(page: Page): string | null {
  return page.startsWith('blog/') ? page.slice('blog/'.length) : null;
}

/** The doc a `docs/<slug>` page shows, or `null` for every other page. */
export function docSlugOf(page: Page): string | null {
  return page.startsWith('docs/') ? page.slice('docs/'.length) : null;
}

/** The plugin a `plugins/<slug>` page shows, or `null` for every other page. */
export function pluginSlugOf(page: Page): string | null {
  return /^plugins\/([a-z0-9-]+)$/.exec(page)?.[1] ?? null;
}

/** The capability a `features/<slug>` page shows, or `null` for every other page. */
export function featureSlugOf(page: Page): string | null {
  return page.startsWith('features/') ? page.slice('features/'.length) : null;
}

/** The localStorage key that records a visitor's explicit language choice. */
export const LANG_CHOICE_KEY = 'atd-lang';

export function isLang(value: unknown): value is Lang {
  return value === 'en' || value === 'zh';
}

/** Remembers an explicit choice so the root page stops suggesting the visitor's browser language. */
export function rememberLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_CHOICE_KEY, lang);
  } catch {
    // Storage can be unavailable (private mode, blocked site data); the choice then lasts one visit.
  }
}
