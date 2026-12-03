/**
 * The docs' search records, built in Node from the parsed docs (`docs-content.ts`) for each
 * language: what the page's search indexes and shows. Text is plain: inline marks, links and code
 * keep only their words, so a search for a command finds the code block that runs it.
 */
import { inlineText } from './editorial-markdown.ts';
import type {
  DocBlock,
  DocContent,
  DocEntry,
  DocSearchRecord,
  DocTextBlock,
} from './src/content/docs-schema.ts';
import type { Lang } from './src/i18n/routes.ts';

function textBlockText(block: DocTextBlock): string {
  if (block.kind === 'paragraph') return inlineText(block.children);
  return block.items.map((item) => inlineText(item)).join('\n');
}

/** A block's words; a `###` heading opens a record of its own and is not text. */
function blockText(block: Exclude<DocBlock, { kind: 'heading' }>): string {
  switch (block.kind) {
    case 'paragraph':
    case 'list':
      return textBlockText(block);
    case 'code':
      return block.text;
    case 'table':
      return [block.head, ...block.rows]
        .map((row) => row.map((cell) => inlineText(cell)).join(' · '))
        .join('\n');
    case 'callout':
      return block.blocks.map(textBlockText).join('\n');
    case 'figure':
      return block.caption === null ? block.alt : `${block.alt}\n${block.caption}`;
  }
}

/** A record being gathered: a section's lead-in, or one of its `###` parts. */
interface Part {
  anchor: string;
  heading: string | null;
  lines: string[];
}

/** Every doc's records in one language, in the hub's order. */
export function docSearchRecords(
  entries: readonly DocEntry[],
  contents: ReadonlyMap<string, DocContent>,
  lang: Lang,
): DocSearchRecord[] {
  return entries.flatMap((entry) => {
    const body = contents.get(entry.slug)?.body[lang];
    if (!body) throw new Error(`Doc ${lang}/${entry.slug}.md has no body to index.`);
    const doc = entry.copy[lang].title;
    const record = (
      anchor: string | null,
      section: string | null,
      heading: string | null,
      lines: readonly string[],
    ): DocSearchRecord => ({
      id: anchor === null ? entry.slug : `${entry.slug}#${anchor}`,
      slug: entry.slug,
      anchor,
      doc,
      section,
      heading,
      text: lines.join('\n'),
    });

    const records = [
      record(null, null, null, [
        entry.copy[lang].description,
        ...body.intro.flatMap((block) => (block.kind === 'heading' ? [] : [blockText(block)])),
      ]),
    ];
    for (const section of body.sections) {
      const title = inlineText(section.title);
      let part: Part = { anchor: section.id, heading: null, lines: [] };
      const close = () => records.push(record(part.anchor, title, part.heading, part.lines));
      for (const block of section.blocks) {
        if (block.kind === 'heading') {
          close();
          part = { anchor: block.id, heading: inlineText(block.children), lines: [] };
        } else part.lines.push(blockText(block));
      }
      close();
    }
    return records;
  });
}
