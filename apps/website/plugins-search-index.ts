import type {
  PluginDetail,
  PluginEntry,
  PluginSearchRecord,
} from './src/content/plugins-schema.ts';
import type { Lang } from './src/i18n/routes.ts';

/**
 * Builds one language's MiniSearch records from the validated plugin entries and details at build
 * time, so search finds a plugin by its own words (tagline, overview, uses), by the labels of its
 * parts and settings, by what it asks permission for, and by the websites it connects to.
 */
export function pluginSearchRecords(
  entries: readonly PluginEntry[],
  details: ReadonlyMap<string, PluginDetail>,
  lang: Lang,
): PluginSearchRecord[] {
  return entries.map((entry) => {
    const detail = details.get(entry.slug);
    if (!detail) throw new Error(`Plugin "${entry.slug}" has no detail payload to index.`);
    const hubCopy = entry.copy[lang];
    const detailCopy = detail.copy[lang];
    const partTerms = detail.places.flatMap((place) =>
      place.parts.flatMap((part) => [part.label?.[lang], part.detail?.[lang]]),
    );
    const settingTerms = detail.settings.flatMap((field) => [
      field.title[lang],
      field.description?.[lang],
    ]);
    // The slug stays searchable but goes last, so a snippet that runs on from the summary reads
    // the plugin's own words rather than its id.
    const text = [
      hubCopy.tagline,
      ...detail.keywords,
      ...detailCopy.overview,
      ...detailCopy.uses.flatMap((use) => [use.title, use.text]),
      ...entry.themes.map((theme) => theme.title[lang]),
      ...partTerms,
      ...settingTerms,
      ...detail.review.capabilities.map((cap) => cap.purpose[lang]),
      ...detail.review.netHosts,
      entry.slug,
    ]
      .filter((term): term is string => typeof term === 'string' && term !== '')
      .join('\n');

    return {
      id: entry.slug,
      slug: entry.slug,
      title: hubCopy.title,
      category: entry.category,
      summary: hubCopy.summary,
      text,
    };
  });
}
