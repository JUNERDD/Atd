import type { BlogBlock, BlogInline, BlogNoteKind } from './src/content/blog-schema.ts';
import {
  isListToken,
  markdown,
  parseInlines,
  parseListItem,
  type Fail,
} from './editorial-markdown.ts';

/**
 * Build-time parser for the blog's constrained editorial Markdown subset: paragraphs and flat
 * lists of the inline subset `editorial-markdown.ts` defines, which the docs share.
 */
function failIn(file: string, context: string): Fail {
  return (message) => {
    throw new Error(`Blog post ${file} (${context}): ${message}`);
  };
}

/** Parses a highlight's `body` into paragraphs and flat lists. */
export function parseHighlightBody(body: string, file: string, title: string): BlogBlock[] {
  const fail = failIn(file, `highlight “${title}”`);
  const tokens = markdown.lexer(body);
  const blocks: BlogBlock[] = [];
  for (const token of tokens) {
    if (token.type === 'space') continue;
    if (token.type === 'paragraph') {
      blocks.push({ kind: 'paragraph', children: parseInlines(token.tokens, fail) });
      continue;
    }
    if (isListToken(token)) {
      if (token.items.length === 0) return fail('has an empty list.');
      blocks.push({
        kind: 'list',
        ordered: Boolean(token.ordered),
        items: token.items.map((item) => parseListItem(item, fail)),
      });
      continue;
    }
    return fail(`uses unsupported Markdown block token “${token.type}”.`);
  }
  if (blocks.length === 0) return fail('cannot have an empty body.');
  return blocks;
}

/** Parses a tail note's `text` (`improvements`, `fixes`, or `other`) as a single inline-only paragraph. */
export function parseNoteText(
  text: string,
  file: string,
  kind: BlogNoteKind,
  index: number,
): BlogInline[] {
  const fail = failIn(file, `${kind} #${index + 1}`);
  const blocks = markdown.lexer(text).filter((token) => token.type !== 'space');
  if (blocks.length === 0) return fail('cannot have empty text.');
  if (blocks.length > 1) {
    return fail('must be a single inline paragraph without lists or extra blocks.');
  }
  const [only] = blocks;
  if (!only || only.type !== 'paragraph') {
    return fail(
      `uses unsupported Markdown block token “${only?.type ?? 'empty'}” (notes allow inline formatting only).`,
    );
  }
  return parseInlines(only.tokens, fail);
}

/** Parses a fix's `text` as a single inline-only paragraph. */
export function parseFixText(text: string, file: string, index: number): BlogInline[] {
  return parseNoteText(text, file, 'fixes', index);
}
