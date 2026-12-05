import { htmlLang, pagePath, type Lang } from '../i18n/routes.ts';
import {
  baseNodes,
  breadcrumbList,
  homeCrumb,
  schemaIds,
  type PageFacts,
} from '../structured-data.ts';

/**
 * What one language's head says about a doc. The docs are build-time content
 * (`virtual:atd-docs`), which only the server bundle imports, so the server entry passes these in.
 */
export interface DocHead {
  slug: string;
  title: string;
  description: string;
  /** The doc's section, by its name in this language. */
  section: string;
  /** The last substantive edit, `YYYY-MM-DD`. */
  updated: string;
}

/** The latest `updated` of the docs: the hub's `dateModified` and its sitemap `lastmod`. */
export function docsUpdated(docs: readonly { updated: string }[]): string | undefined {
  return docs.reduce<string | undefined>(
    (latest, doc) => (latest === undefined || doc.updated > latest ? doc.updated : latest),
    undefined,
  );
}

function hubCrumb(lang: Lang, siteUrl: string, docsName: string) {
  return { name: docsName, item: `${siteUrl}${pagePath(lang, 'docs')}` };
}

/**
 * Schema.org graph for `/docs` and `/zh/docs`: a `CollectionPage` whose main entity is an
 * `ItemList` of the docs in the hub's order, and its `BreadcrumbList`.
 */
export function docsHubStructuredData(
  lang: Lang,
  siteUrl: string,
  homeName: string,
  docsName: string,
  page: PageFacts,
  docs: readonly DocHead[],
): object {
  const ids = schemaIds(siteUrl);
  const url = `${siteUrl}${pagePath(lang, 'docs')}`;
  const listId = `${url}#docs`;
  const updated = docsUpdated(docs);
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
        numberOfItems: docs.length,
        itemListElement: docs.map((doc, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          url: `${siteUrl}${pagePath(lang, `docs/${doc.slug}`)}`,
          name: doc.title,
        })),
      },
      breadcrumbList(`${url}#breadcrumb`, [
        homeCrumb(lang, siteUrl, homeName),
        hubCrumb(lang, siteUrl, docsName),
      ]),
    ],
  };
}

/**
 * Schema.org graph for one doc: its `WebPage`, the `TechArticle` it holds (about the app, dated by
 * the doc's `updated`, in its section), and the home › docs › doc `BreadcrumbList`.
 */
export function docStructuredData(
  lang: Lang,
  siteUrl: string,
  homeName: string,
  docsName: string,
  doc: DocHead,
  page: PageFacts,
): object {
  const ids = schemaIds(siteUrl);
  const url = `${siteUrl}${pagePath(lang, `docs/${doc.slug}`)}`;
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
        dateModified: doc.updated,
      },
      {
        '@type': 'TechArticle',
        '@id': `${url}#article`,
        headline: doc.title,
        description: doc.description,
        articleSection: doc.section,
        dateModified: doc.updated,
        url,
        inLanguage: htmlLang[lang],
        author: { '@id': ids.author },
        publisher: { '@id': ids.author },
        about: { '@id': ids.app },
        mainEntityOfPage: { '@id': webpageId },
      },
      breadcrumbList(`${url}#breadcrumb`, [
        homeCrumb(lang, siteUrl, homeName),
        hubCrumb(lang, siteUrl, docsName),
        { name: doc.title, item: url },
      ]),
    ],
  };
}
