import { loadDocsSearch } from 'virtual:atd-docs';
import type { DocSearchRecord } from '../../../content/docs-schema';
import { htmlLang, pagePath, type Lang } from '../../../i18n/routes';
import { snippetOf, type Snippet } from './snippet';
import { createTokenizer } from './tokenize';

/** One result: the stretch of a doc it found, where it leads, and the text it shows. */
export interface DocSearchHit {
  record: DocSearchRecord;
  href: string;
  snippet: Snippet;
}

export type DocsSearch = (query: string) => DocSearchHit[];

const MAX_HITS = 24;

/**
 * Builds one language's search over its records: full-text and ranked (MiniSearch, loaded with
 * the records when search first opens), headings weighing more than text, with prefix matching for
 * words being typed and fuzzy matching for misspelled words of four letters or more (one edit, two
 * from six letters).
 */
export async function createDocsSearch(lang: Lang): Promise<DocsSearch> {
  const [{ default: MiniSearch }, records] = await Promise.all([
    import('minisearch'),
    loadDocsSearch(lang),
  ]);
  const index = new MiniSearch<DocSearchRecord>({
    fields: ['heading', 'section', 'doc', 'text'],
    // A doc's opening is found under the doc's title, as a part is under its own heading, so a
    // search for a doc's name leads to its start rather than to a part that names it.
    extractField: (record, field) =>
      field === 'heading' && record.anchor === null
        ? record.doc
        : (record[field as keyof DocSearchRecord] ?? ''),
    tokenize: createTokenizer(htmlLang[lang]),
    processTerm: (term) => term.toLowerCase(),
    searchOptions: {
      boost: { heading: 3, section: 2.5, doc: 2 },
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
        const path = pagePath(lang, `docs/${record.slug}`);
        return [
          {
            record,
            href: record.anchor === null ? path : `${path}#${record.anchor}`,
            snippet: snippetOf(record.text, result.terms),
          },
        ];
      });
}
