import { loadPluginsSearch } from 'virtual:atd-plugins';
import type { PluginSearchRecord } from '../../../content/plugins-schema';
import { htmlLang, pagePath, type Lang } from '../../../i18n/routes';
import { snippetOf, type Snippet } from '../../docs/search/snippet';
import { createTokenizer } from '../../docs/search/tokenize';

export interface PluginSearchHit {
  record: PluginSearchRecord;
  href: string;
  snippet: Snippet;
}

export type PluginsSearch = (query: string) => PluginSearchHit[];

const MAX_HITS = 20;

/**
 * Builds one language's MiniSearch index over curated plugin records, loaded lazily on first
 * search open alongside `minisearch`.
 */
export async function createPluginsSearch(lang: Lang): Promise<PluginsSearch> {
  const [{ default: MiniSearch }, records] = await Promise.all([
    import('minisearch'),
    loadPluginsSearch(lang),
  ]);
  const index = new MiniSearch<PluginSearchRecord>({
    fields: ['title', 'summary', 'text'],
    tokenize: createTokenizer(htmlLang[lang]),
    processTerm: (term) => term.toLowerCase(),
    searchOptions: {
      boost: { title: 3, summary: 2 },
      prefix: true,
      fuzzy: (term) => (term.length >= 4 ? 0.25 : false),
    },
  });
  index.addAll(records);
  const byId = new Map(records.map((record) => [record.id, record]));

  return (query) =>
    index
      .search(query)
      .slice(0, MAX_HITS)
      .flatMap((result) => {
        const record = byId.get(String(result.id));
        if (!record) return [];
        return [
          {
            record,
            href: pagePath(lang, `plugins/${record.slug}`),
            snippet: snippetOf(`${record.summary} ${record.text}`, result.terms),
          },
        ];
      });
}
