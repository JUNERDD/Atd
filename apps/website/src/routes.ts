import { join } from 'node:path';
import { getAppDirectory, layout, route, type RouteConfig } from '@react-router/dev/routes';
import { loadPosts } from '../blog-content.ts';
import { loadDocs } from '../docs-content.ts';
import { listPluginRoutes } from '../plugins-content.ts';
import { pluginListingOf } from './content/plugin-listing.ts';
import {
  docSlugOf,
  featureSlugOf,
  pluginSlugOf,
  postSlugOf,
  sitePages,
  type Page,
} from './i18n/routes.ts';

const root = join(getAppDirectory(), '..');
const publicDir = join(root, 'public');
const ignoreWatch = () => {};
const pages = sitePages(
  loadPosts(root, publicDir, ignoreWatch),
  loadDocs(root, publicDir, ignoreWatch).entries,
  listPluginRoutes(root),
);

/** The module that renders `page`; the pages of one kind (every post, every doc) share one. */
function moduleOf(page: Page): string {
  if (docSlugOf(page) !== null) return 'routes/doc.tsx';
  if (pluginListingOf(page)) return 'routes/plugins.tsx';
  if (pluginSlugOf(page) !== null) return 'routes/plugin.tsx';
  if (postSlugOf(page) !== null) return 'routes/post.tsx';
  if (featureSlugOf(page) !== null) return 'routes/feature.tsx';
  return `routes/${page}.tsx`;
}

/**
 * One route per page, matching it in both languages (`/blog`, `/zh/blog`), whose id is the page
 * (`pageOfRoute` in src/i18n/routes.ts). Posts, docs and capabilities get a route each rather than
 * one with a slug parameter, so an address the site does not have matches only the missing page,
 * as the static `404.html` that answers it does.
 */
function pageRoute(page: Page) {
  return route(page === 'home' ? 'zh?' : `zh?/${page}`, moduleOf(page), { id: page });
}

const isDoc = (page: Page) => docSlugOf(page) !== null;

/**
 * Every page but the diagnostic one shares the site's bars (`site`), which stay in place while
 * the page between them changes; the docs share the list beside them too (`doc-layout`).
 */
export default [
  layout('routes/site.tsx', { id: 'site' }, [
    ...pages.filter((page) => page !== 'debug' && !isDoc(page)).map(pageRoute),
    layout('routes/doc-layout.tsx', { id: 'doc-layout' }, pages.filter(isDoc).map(pageRoute)),
    route('*', 'routes/not-found.tsx', { id: 'not-found' }),
  ]),
  pageRoute('debug'),
] satisfies RouteConfig;
