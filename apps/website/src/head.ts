import type { MetaDescriptor } from 'react-router';
import { site } from './content/site.ts';
import { htmlLang, LANGS, pagePath, type Lang, type Page } from './i18n/routes.ts';
import { blogCopy } from './pages/blog/copy.ts';
import { pageHead, siteHeadCopy, type HeadOptions, type PostHead } from './seo/page-head.ts';

const INDEX_ROBOTS = 'index, follow, max-image-preview:large, max-snippet:-1';
const NO_INDEX_ROBOTS = 'noindex, nofollow';

export function feedPath(lang: Lang): string {
  return lang === 'zh' ? '/zh/feed.xml' : '/feed.xml';
}

/**
 * Open Graph article tags for a release post: its dates (a post is not revised after publishing,
 * so it was last modified when published), author, the blog as its section, and its keywords.
 */
function articleTags(lang: Lang, post: PostHead): MetaDescriptor[] {
  return [
    { property: 'og:type', content: 'article' },
    { property: 'article:published_time', content: post.published },
    { property: 'article:modified_time', content: post.published },
    { property: 'article:author', content: `https://github.com/${site.author}` },
    { property: 'article:section', content: blogCopy[lang].title },
    ...(post.keywords ?? []).map((keyword) => ({ property: 'article:tag', content: keyword })),
  ];
}

/**
 * The `<head>` tags of one language's page, as route `meta` descriptors (src/seo/route-meta.ts):
 * title, description, robots directives, canonical and alternate language links, RSS alternate,
 * optional high-priority cover preload, Open Graph and X cards, and schema.org structured data.
 * `siteUrl` is the production origin without trailing slash.
 */
export function headTags(
  lang: Lang,
  siteUrl: string,
  page: Page,
  options: HeadOptions = {},
): MetaDescriptor[] {
  const head = pageHead(lang, siteUrl, page, options);
  const { title, description } = head;
  const identity: MetaDescriptor[] = [
    { title },
    { name: 'description', content: description },
    { name: 'robots', content: head.visibility === 'indexed' ? INDEX_ROBOTS : NO_INDEX_ROBOTS },
    { name: 'application-name', content: site.name },
    { name: 'apple-mobile-web-app-title', content: site.name },
  ];
  if (head.visibility === 'missing') return identity;

  const url = `${siteUrl}${pagePath(lang, page)}`;
  const { share } = head;
  const link = (props: Record<string, string>): MetaDescriptor => ({ tagName: 'link', ...props });
  return [
    ...identity,
    link({ rel: 'canonical', href: url }),
    ...LANGS.map((other) =>
      link({
        rel: 'alternate',
        hrefLang: htmlLang[other],
        href: `${siteUrl}${pagePath(other, page)}`,
      }),
    ),
    link({ rel: 'alternate', hrefLang: 'x-default', href: `${siteUrl}${pagePath('en', page)}` }),
    ...(head.visibility === 'indexed'
      ? [
          link({
            rel: 'alternate',
            type: 'application/rss+xml',
            title: blogCopy[lang].rssTitle,
            href: `${siteUrl}${feedPath(lang)}`,
          }),
        ]
      : []),
    ...(options.preloadImage
      ? [link({ rel: 'preload', as: 'image', href: options.preloadImage, fetchPriority: 'high' })]
      : []),
    ...(head.post ? articleTags(lang, head.post) : [{ property: 'og:type', content: 'website' }]),
    { property: 'og:site_name', content: site.name },
    { property: 'og:title', content: title },
    { property: 'og:description', content: description },
    { property: 'og:url', content: url },
    { property: 'og:locale', content: siteHeadCopy[lang].ogLocale },
    ...LANGS.filter((other) => other !== lang).map((other) => ({
      property: 'og:locale:alternate',
      content: siteHeadCopy[other].ogLocale,
    })),
    { property: 'og:image', content: share.url },
    { property: 'og:image:type', content: share.type },
    { property: 'og:image:width', content: String(share.width) },
    { property: 'og:image:height', content: String(share.height) },
    { property: 'og:image:alt', content: share.alt },
    { name: 'twitter:card', content: 'summary_large_image' },
    { name: 'twitter:title', content: title },
    { name: 'twitter:description', content: description },
    { name: 'twitter:image', content: share.url },
    { name: 'twitter:image:alt', content: share.alt },
    ...(head.structuredData ? [{ 'script:ld+json': head.structuredData }] : []),
  ];
}
