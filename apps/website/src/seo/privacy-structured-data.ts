import { privacyPolicy } from '../content/privacy-policy/index.ts';
import { htmlLang, pagePath, type Lang } from '../i18n/routes.ts';
import {
  baseNodes,
  breadcrumbList,
  homeCrumb,
  schemaIds,
  type PageFacts,
} from '../structured-data.ts';

/**
 * Schema.org graph for `/privacy` and `/zh/privacy`: a `WebPage` about the app dated by
 * `privacyPolicy.updated`, with a home › Privacy Policy `BreadcrumbList`.
 */
export function privacyStructuredData(
  lang: Lang,
  siteUrl: string,
  homeName: string,
  page: PageFacts,
): object {
  const ids = schemaIds(siteUrl);
  const copy = privacyPolicy.copy[lang];
  const url = `${siteUrl}${pagePath(lang, 'privacy')}`;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      ...baseNodes(siteUrl),
      {
        '@type': 'WebPage',
        '@id': `${url}#webpage`,
        url,
        name: page.title,
        description: page.description,
        inLanguage: htmlLang[lang],
        isPartOf: { '@id': ids.website },
        about: { '@id': ids.app },
        breadcrumb: { '@id': `${url}#breadcrumb` },
        primaryImageOfPage: { '@type': 'ImageObject', url: page.image },
        dateModified: privacyPolicy.updated,
        ...(copy.keywords.length > 0 ? { keywords: copy.keywords.join(', ') } : {}),
      },
      breadcrumbList(`${url}#breadcrumb`, [
        homeCrumb(lang, siteUrl, homeName),
        { name: copy.eyebrow, item: url },
      ]),
    ],
  };
}
