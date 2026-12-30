import type { MetaFunction } from 'react-router';
import posts from 'virtual:atd-blog';
import { docs } from 'virtual:atd-docs';
import { plugins } from 'virtual:atd-plugins';
import type { DocEntry } from '../content/docs-schema.ts';
import { docSection } from '../content/docs-sections.ts';
import { pluginBatch, pluginListingOf } from '../content/plugin-listing.ts';
import type { PluginEntry } from '../content/plugins-schema.ts';
import { headTags } from '../head.ts';
import {
  docSlugOf,
  langOfPage,
  pageOfRoute,
  pluginSlugOf,
  postSlugOf,
  type Lang,
  type Page,
} from '../i18n/routes.ts';
import { pluginsCopy } from '../pages/plugins/copy.ts';
import { detailCopy } from '../pages/plugins/detail-copy.ts';
import type { loader as rootLoader } from '../root.tsx';
import type { BlogIndexPostData } from './blog-structured-data.ts';
import type { DocHead } from './docs-structured-data.ts';
import type { HeadOptions, PostHead } from './page-head.ts';
import type { PluginHead } from './plugins-structured-data.ts';

/** A post page's own title, description, date, share image, and section titles for its head tags. */
function postHead(lang: Lang, page: Page): PostHead | undefined {
  const slug = postSlugOf(page);
  const post = slug === null ? undefined : posts.find((candidate) => candidate.slug === slug);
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

function pluginHead(lang: Lang, plugin: PluginEntry): PluginHead {
  const copy = plugin.copy[lang];
  return {
    slug: plugin.slug,
    title: copy.title,
    description: copy.summary,
    version: plugin.version,
    category: pluginsCopy[lang].categoryNames[plugin.category],
    updated: plugin.updated,
    requirements: detailCopy[lang].requires(plugin.minAtd),
  };
}

/** Use exactly the plugins linked in this listing's initial HTML, including its featured card. */
function pluginsHead(lang: Lang, page: Page): Pick<HeadOptions, 'plugin' | 'plugins'> {
  const listing = pluginListingOf(page);
  if (listing) {
    const { entries } = pluginBatch(plugins, listing);
    return { plugins: entries.map((plugin) => pluginHead(lang, plugin)) };
  }
  const slug = pluginSlugOf(page);
  const plugin = slug === null ? undefined : plugins.find((candidate) => candidate.slug === slug);
  return plugin ? { plugin: pluginHead(lang, plugin) } : {};
}

/** The image a page leads with, which its head asks the browser to fetch first. */
function leadPreloadImage(lang: Lang, page: Page, post: PostHead | undefined): string | undefined {
  if (post?.image) return post.image.src;
  if (page === 'blog') return posts[0]?.copy[lang].highlights[0]?.image.src;
  return undefined;
}

/**
 * Every page route's `meta`: the page is the route's id (src/routes.ts) and its language comes
 * from the address, so the tags are the same whether the page was prerendered or reached by a
 * link. The origin for absolute URLs is the build's (the root route's loader).
 */
export const pageMeta: MetaFunction<unknown, { root: typeof rootLoader }> = ({
  matches,
  location,
}) => {
  const page = pageOfRoute(matches.at(-1)?.id);
  const lang = langOfPage(page, location.pathname);
  const facts = matches.find((match) => match.id === 'root')?.loaderData;
  if (!facts) throw new Error('The root route has no site facts for the head.');
  const { siteUrl } = facts;
  const post = postHead(lang, page);
  const preloadImage = leadPreloadImage(lang, page, post);
  return headTags(lang, siteUrl, page, {
    ...(post ? { post } : {}),
    ...(page === 'blog' ? { blogPosts: blogIndexPosts(lang, siteUrl) } : {}),
    ...docsHead(lang, page),
    ...pluginsHead(lang, page),
    ...(preloadImage ? { preloadImage } : {}),
  });
};
