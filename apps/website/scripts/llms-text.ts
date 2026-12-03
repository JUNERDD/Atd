/**
 * How the plain-text references for language models (`llms-outputs.ts`, `llms-docs.ts`) write
 * the site's content: inline text and text blocks as Markdown, and the lines that link a page's
 * English and Chinese editions.
 */
import type { BlogBlock, BlogInline } from '../src/content/blog-schema.ts';
import { pagePath, type Page } from '../src/i18n/routes.ts';

/**
 * Inline content as Markdown text, each link's target after its text. `resolveHref` makes a
 * site-relative target absolute; the blog's links already are.
 */
export function inlineToText(
  nodes: readonly BlogInline[],
  resolveHref: (href: string) => string = (href) => href,
): string {
  return nodes
    .map((node) => {
      if (typeof node === 'string') return node;
      if (node.kind === 'code') return `\`${node.text}\``;
      if (node.kind === 'link')
        return `${inlineToText(node.children, resolveHref)} (${resolveHref(node.href)})`;
      return inlineToText(node.children, resolveHref);
    })
    .join('');
}

/** A paragraph, or a list with one item per line. */
export function blockToMarkdown(block: BlogBlock, resolveHref?: (href: string) => string): string {
  if (block.kind === 'paragraph') return inlineToText(block.children, resolveHref);
  return block.items
    .map(
      (item, index) =>
        `${block.ordered ? `${index + 1}.` : '-'} ${inlineToText(item, resolveHref)}`,
    )
    .join('\n');
}

/** An index line: the English page, what it holds, and its Chinese edition. */
export function indexLine(origin: string, page: Page, name: string, summary: string): string {
  return `- [${name}](${origin}${pagePath('en', page)}): ${summary} ([中文](${origin}${pagePath('zh', page)}))`;
}

/** Both editions' URLs, under a heading of `llms-full.txt`. */
export function editionLines(origin: string, page: Page): string[] {
  return [
    `- English: ${origin}${pagePath('en', page)}`,
    `- 简体中文: ${origin}${pagePath('zh', page)}`,
  ];
}
