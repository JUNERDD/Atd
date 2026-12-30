import { listingPage, type PluginListing } from '../content/plugin-listing.ts';
import { htmlLang, pagePath, type Lang } from '../i18n/routes.ts';
import {
  baseNodes,
  breadcrumbList,
  homeCrumb,
  schemaIds,
  type PageFacts,
} from '../structured-data.ts';

/** Head facts for one plugin page, passed from build-time `virtual:atd-plugins`. */
export interface PluginHead {
  slug: string;
  title: string;
  description: string;
  version: string;
  category: string;
  updated: string;
  /** The Atd release it needs, in the page's language (`Requires Atd 0.13 or later`). */
  requirements: string;
}

/** Use the latest update among the listed plugins for dateModified and sitemap lastmod. */
export function pluginsUpdated(plugins: readonly { updated: string }[]): string | undefined {
  return plugins.reduce<string | undefined>(
    (latest, plugin) => (latest === undefined || plugin.updated > latest ? plugin.updated : latest),
    undefined,
  );
}

function hubCrumb(lang: Lang, siteUrl: string, pluginsName: string) {
  return { name: pluginsName, item: `${siteUrl}${pagePath(lang, 'plugins')}` };
}

/**
 * A catalog or category page lists the plugins on this page and links back to the catalog.
 */
export function pluginsHubStructuredData(
  lang: Lang,
  siteUrl: string,
  homeName: string,
  pluginsName: string,
  page: PageFacts,
  plugins: readonly PluginHead[],
  listing: PluginListing,
): object {
  const ids = schemaIds(siteUrl);
  const route = listingPage(listing.shelf, listing.number);
  const url = `${siteUrl}${pagePath(lang, route)}`;
  const listId = `${url}#plugins`;
  const updated = pluginsUpdated(plugins);
  return {
    '@context': 'https://schema.org',
    '@graph': [
      ...baseNodes(siteUrl),
      {
        '@type': 'CollectionPage',
        '@id': `${url}#webpage`,
        url,
        name: page.title,
        description: page.description,
        inLanguage: htmlLang[lang],
        isPartOf: { '@id': ids.website },
        about: { '@id': ids.app },
        breadcrumb: { '@id': `${url}#breadcrumb` },
        primaryImageOfPage: { '@type': 'ImageObject', url: page.image },
        ...(updated ? { dateModified: updated } : {}),
        mainEntity: { '@id': listId },
      },
      {
        '@type': 'ItemList',
        '@id': listId,
        numberOfItems: plugins.length,
        itemListElement: plugins.map((plugin, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          url: `${siteUrl}${pagePath(lang, `plugins/${plugin.slug}`)}`,
          name: plugin.title,
        })),
      },
      breadcrumbList(`${url}#breadcrumb`, [
        homeCrumb(lang, siteUrl, homeName),
        hubCrumb(lang, siteUrl, pluginsName),
        ...(route === 'plugins' ? [] : [{ name: page.title, item: url }]),
      ]),
    ],
  };
}

/**
 * Schema.org graph for `/plugins/<slug>` and `/zh/plugins/<slug>`: its `WebPage`, a
 * `SoftwareApplication` describing the plugin extension for Atd, and its `BreadcrumbList`.
 */
export function pluginStructuredData(
  lang: Lang,
  siteUrl: string,
  homeName: string,
  pluginsName: string,
  plugin: PluginHead,
  page: PageFacts,
): object {
  const ids = schemaIds(siteUrl);
  const url = `${siteUrl}${pagePath(lang, `plugins/${plugin.slug}`)}`;
  const webpageId = `${url}#webpage`;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      ...baseNodes(siteUrl),
      {
        '@type': 'WebPage',
        '@id': webpageId,
        url,
        name: page.title,
        description: page.description,
        inLanguage: htmlLang[lang],
        isPartOf: { '@id': ids.website },
        about: { '@id': ids.app },
        breadcrumb: { '@id': `${url}#breadcrumb` },
        primaryImageOfPage: { '@type': 'ImageObject', url: page.image },
        dateModified: plugin.updated,
      },
      {
        '@type': 'SoftwareApplication',
        '@id': `${url}#plugin`,
        name: plugin.title,
        description: plugin.description,
        softwareVersion: plugin.version,
        softwareRequirements: plugin.requirements,
        applicationCategory: 'DeveloperApplication',
        applicationSubCategory: plugin.category,
        operatingSystem: 'macOS 15+',
        url,
        inLanguage: htmlLang[lang],
        author: { '@id': ids.author },
        publisher: { '@id': ids.author },
        isPartOf: { '@id': ids.app },
        mainEntityOfPage: { '@id': webpageId },
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'USD',
        },
      },
      breadcrumbList(`${url}#breadcrumb`, [
        homeCrumb(lang, siteUrl, homeName),
        hubCrumb(lang, siteUrl, pluginsName),
        { name: plugin.title, item: url },
      ]),
    ],
  };
}
