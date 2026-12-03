/**
 * The docs in the plain-text references for language models: one index line per doc in
 * `llms.txt`, and every doc's English text as Markdown in `llms-full.txt`.
 */
import type { DocBlock, DocBody, DocContent, DocEntry } from '../src/content/docs-schema.ts';
import { DOC_SECTIONS } from '../src/content/docs-sections.ts';
import { pagePath } from '../src/i18n/routes.ts';
import { docsCopy } from '../src/pages/docs/copy.ts';
import { blockToMarkdown, editionLines, indexLine, inlineToText } from './llms-text.ts';

/** The `llms.txt` lines: the hub, then each doc with its description. */
export function docsIndexLines(origin: string, docs: readonly DocEntry[]): string[] {
  return [
    indexLine(origin, 'docs', docsCopy.en.title, docsCopy.en.headDescription),
    ...docs.map((doc) =>
      indexLine(origin, `docs/${doc.slug}`, doc.copy.en.title, doc.copy.en.description),
    ),
  ];
}

const CALLOUT_LABELS = docsCopy.en.callouts;

/** One block of a doc's English body as Markdown; a `###` sits under its section's `#####`. */
function docBlockToMarkdown(
  block: DocBlock,
  resolveHref: (href: string) => string,
  origin: string,
): string {
  switch (block.kind) {
    case 'paragraph':
    case 'list':
      return blockToMarkdown(block, resolveHref);
    case 'heading':
      return `###### ${inlineToText(block.children, resolveHref)}`;
    case 'code':
      return [
        `\`\`\`${block.lang}${block.title ? ` title="${block.title}"` : ''}`,
        block.text,
        '```',
      ].join('\n');
    case 'table': {
      const row = (cells: readonly (typeof block.head)[number][]) =>
        `| ${cells.map((cell) => inlineToText(cell, resolveHref).replaceAll('|', '\\|')).join(' | ')} |`;
      return [
        row(block.head),
        `|${block.head.map(() => ' --- |').join('')}`,
        ...block.rows.map(row),
      ].join('\n');
    }
    case 'callout':
      return [
        `> **${CALLOUT_LABELS[block.tone]}:**`,
        ...block.blocks.flatMap((inner) =>
          blockToMarkdown(inner, resolveHref)
            .split('\n')
            .map((line) => `> ${line}`),
        ),
      ].join('\n');
    case 'figure':
      return `![${block.alt}](${origin}${block.image.src})${block.caption ? `\n\n${block.caption}` : ''}`;
  }
}

function bodyLines(body: DocBody, resolveHref: (href: string) => string, origin: string): string[] {
  const blocks = (list: readonly DocBlock[]) =>
    list.flatMap((block) => [docBlockToMarkdown(block, resolveHref, origin), '']);
  return [
    ...blocks(body.intro),
    ...body.sections.flatMap((section) => [
      `##### ${inlineToText(section.title, resolveHref)}`,
      '',
      ...blocks(section.blocks),
    ]),
  ];
}

/**
 * The `llms-full.txt` part for the docs: each section, then each of its docs' English text with
 * its site-relative links made absolute. `bodies` holds every doc's body, loaded by the prerender.
 */
export function docsReferenceLines(
  origin: string,
  docs: readonly DocEntry[],
  bodies: ReadonlyMap<string, DocContent>,
): string[] {
  return DOC_SECTIONS.flatMap((section) => {
    const inSection = docs.filter((doc) => doc.section === section.id);
    if (inSection.length === 0) return [];
    return [
      `### ${section.title.en}`,
      '',
      section.summary.en,
      '',
      ...inSection.flatMap((doc) => {
        const content = bodies.get(doc.slug);
        if (!content) throw new Error(`llms-full.txt needs the body of docs/${doc.slug}.`);
        const pageUrl = `${origin}${pagePath('en', `docs/${doc.slug}`)}`;
        const resolveHref = (href: string) => {
          if (href.startsWith('#')) return `${pageUrl}${href}`;
          if (href.startsWith('/')) return `${origin}${href}`;
          return href;
        };
        return [
          `#### ${doc.copy.en.title}`,
          '',
          ...editionLines(origin, `docs/${doc.slug}`),
          '',
          doc.copy.en.description,
          '',
          ...bodyLines(content.body.en, resolveHref, origin),
        ];
      }),
    ];
  });
}
