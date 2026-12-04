import type {
  PluginDetail,
  PluginEntry,
  PluginSearchRecord,
} from './src/content/plugins-schema.ts';
import type { Lang } from './src/i18n/routes.ts';

/**
 * Builds one language's MiniSearch records from the validated plugin entries and details at build
 * time so search indexes titles, summaries, overviews, highlights, keywords, and component names.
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
    const componentTerms = detail.review.contents.flatMap((item) => [
      item.kind,
      item.name,
      ...(item.label ? [item.label[lang]] : []),
    ]);
    const capabilityTerms = detail.review.capabilities.flatMap((cap) => [
      cap.op,
      cap.purpose[lang],
      ...(cap.hosts ?? []),
    ]);
    const hookTerms = detail.review.hooks.flatMap((hook) => [hook.event, hook.mode]);
    const text = [
      entry.slug,
      entry.category,
      `L${entry.layer}`,
      ...detail.keywords,
      ...detailCopy.overview,
      ...detailCopy.highlights,
      ...componentTerms,
      ...capabilityTerms,
      ...hookTerms,
    ].join('\n');

    return {
      id: entry.slug,
      slug: entry.slug,
      title: hubCopy.title,
      category: entry.category,
      layer: entry.layer,
      summary: hubCopy.summary,
      text,
    };
  });
}
