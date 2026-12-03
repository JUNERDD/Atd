import { renderToString } from 'react-dom/server';
import posts from 'virtual:atd-blog';
import { docs, loadDoc } from 'virtual:atd-docs';
import { App } from './app';
import type { DocContent, DocEntry } from './content/docs-schema';
import { docSection } from './content/docs-sections';
import { featurePages } from './content/features';
import { renderHead } from './head';
import {
  docSlugOf,
  htmlLang,
  LANGS,
  pagePath,
  postSlugOf,
  type Lang,
  type Page,
} from './i18n/routes';
import { GITHUB_STARS_FALLBACK, STAR_META_NAME } from './lib/github-stars';
import type { BlogIndexPostData } from './seo/blog-structured-data';
import type { DocHead } from './seo/docs-structured-data';
import type { HeadOptions, PostHead } from './seo/page-head';

const pages: Page[] = [
  'home',
  'features',
  ...featurePages.map((feature) => `features/${feature.slug}` as const),
  'faq',
  'docs',
  ...docs.map((doc) => `docs/${doc.slug}` as const),
  'blog',
  ...posts.map((post) => `blog/${post.slug}` as const),
  'debug',
];

export { docs, loadDoc, posts };

/** Every prerendered page: its language, its URL path and `hreflang`, and its directory under `dist`. */
export const routes = pages.flatMap((page) =>
  LANGS.map((lang) => {
    const path = pagePath(lang, page);
    return {
      lang,
      page,
      path,
      hreflang: htmlLang[lang],
      dir: path === '/' ? './' : `${path.slice(1)}/`,
      indexable: page !== 'debug',
    };
  }),
);

/** A post page's own title, description, date, share image, and section titles for its head tags. */
function postHead(lang: Lang, page: Page): PostHead | undefined {
  const slug = postSlugOf(page);
  if (slug === null) return undefined;
  const post = posts.find((candidate) => candidate.slug === slug);
  if (!post) return undefined;
  const copy = post.copy[lang];
  const cover = copy.highlights[0];
  return {
    slug: post.slug,
    version: post.version,
    title: copy.title,
    description: copy.summary,
    published: post.date,
    keywords: [`Atd ${post.version}`, ...copy.highlights.map((highlight) => highlight.title)],
    ...(cover ? { image: { ...cover.image, alt: cover.alt } } : {}),
  };
}

function blogIndexPosts(lang: Lang, siteUrl: string): BlogIndexPostData[] {
  return posts.map((post) => {
    const copy = post.copy[lang];
    const cover = copy.highlights[0];
    return {
      slug: post.slug,
      version: post.version,
      title: copy.title,
      description: copy.summary,
      published: post.date,
      ...(cover ? { image: `${siteUrl}${cover.image.src}` } : {}),
    };
  });
}

function docHead(lang: Lang, doc: DocEntry): DocHead {
  const copy = doc.copy[lang];
  return {
    slug: doc.slug,
    title: copy.title,
    description: copy.description,
    section: docSection(doc.section).title[lang],
    updated: doc.updated,
  };
}

/** A doc page's facts for its head tags, or every doc's for the hub's. */
function docsHead(lang: Lang, page: Page): Pick<HeadOptions, 'doc' | 'docs'> {
  if (page === 'docs') return { docs: docs.map((doc) => docHead(lang, doc)) };
  const slug = docSlugOf(page);
  const doc = slug === null ? undefined : docs.find((candidate) => candidate.slug === slug);
  return doc ? { doc: docHead(lang, doc) } : {};
}

function leadPreloadImage(lang: Lang, page: Page, post: PostHead | undefined): string | undefined {
  if (post?.image) return post.image.src;
  if (page === 'blog') return posts[0]?.copy[lang].highlights[0]?.image.src;
  return undefined;
}

/**
 * Renders one language's page: the app markup, its head tags, and the `<html>` attributes. A doc's
 * page also takes the doc's body, which the caller loads first (`loadDoc`).
 */
export function render(
  lang: Lang,
  siteUrl: string,
  page: Page = 'home',
  initialStars: number = GITHUB_STARS_FALLBACK,
  doc?: DocContent,
) {
  const post = postHead(lang, page);
  const preloadImage = leadPreloadImage(lang, page, post);
  const headOptions: HeadOptions = {
    ...(post ? { post } : {}),
    ...(page === 'blog' ? { blogPosts: blogIndexPosts(lang, siteUrl) } : {}),
    ...docsHead(lang, page),
    ...(preloadImage ? { preloadImage } : {}),
  };
  const pageAttr = page === 'not-found' ? ' data-page="not-found"' : '';
  return {
    html: renderToString(<App lang={lang} page={page} initialStars={initialStars} doc={doc} />),
    head: `${renderHead(lang, siteUrl, page, headOptions)}\n    <meta name="${STAR_META_NAME}" content="${initialStars}" />`,
    htmlAttrs: `lang="${htmlLang[lang]}" data-lang="${lang}"${pageAttr}`,
  };
}
