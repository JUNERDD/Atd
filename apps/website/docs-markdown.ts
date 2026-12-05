import type { Token, Tokens } from 'marked';
import type { BlogImage } from './src/content/blog-schema.ts';
import {
  DOC_CALLOUT_TONES,
  type DocBlock,
  type DocBody,
  type DocCalloutTone,
  type DocInline,
  type DocSection,
  type DocTextBlock,
} from './src/content/docs-schema.ts';
import { highlightDocCode } from './docs-highlight.ts';
import {
  inlineText,
  isListToken,
  markdown,
  parseInlines,
  parseListItem,
  type Fail,
} from './editorial-markdown.ts';

/**
 * Build-time parser for a doc's body (`src/content/docs/<lang>/<slug>.md`, after its frontmatter):
 * `##` sections and `###` headings, paragraphs and flat lists of the shared inline subset
 * (`editorial-markdown.ts`), fenced code, tables, `[!NOTE]` / `[!TIP]` / `[!WARNING]` callouts and
 * images standing alone. Anything else fails the build. Runs only in Node (`docs-content.ts`).
 */

/** The languages a code block may name; a block without one is `text`. */
const CODE_LANGS = new Set(['sh', 'json', 'ts', 'js', 'html', 'css', 'text']);
const MAX_TABLE_COLUMNS = 4;

/** A heading the body declared, in order, with the anchor the page gives it. */
export interface DocAnchor {
  level: 2 | 3;
  id: string;
}

export interface DocParseContext {
  fail: Fail;
  /** The anchor of the body's `index`-th heading (`##` or `###`), whose plain text is `text`. */
  anchor: (index: number, level: 2 | 3, text: string) => string;
  /** Resolves an image's public path to the file and its intrinsic size. */
  image: (src: string) => BlogImage;
}

export interface ParsedDoc {
  body: DocBody;
  anchors: DocAnchor[];
  /** Every link's URL, so the caller can check those that point into the docs. */
  links: string[];
}

function collectLinks(nodes: readonly DocInline[], links: string[]): void {
  for (const node of nodes) {
    if (typeof node === 'string' || node.kind === 'code') continue;
    if (node.kind === 'link') links.push(node.href);
    collectLinks(node.children, links);
  }
}

function within(fail: Fail, where: string): Fail {
  return (message) => fail(`${where}: ${message}`);
}

/** A fence's info string: a language, then optionally `title="…"`. */
function codeInfo(info: string, fail: Fail): { lang: string; title: string | null } {
  const match = /^(?<lang>[a-z]+)?(?:\s+title="(?<title>[^"]+)")?$/.exec(info.trim());
  if (!match?.groups) return fail(`has a code fence info string “${info}” it cannot read.`);
  const lang = match.groups.lang ?? 'text';
  if (!CODE_LANGS.has(lang)) return fail(`uses code language “${lang}”.`);
  return { lang, title: match.groups.title ?? null };
}

function calloutTone(marker: string): DocCalloutTone | undefined {
  const tone = marker.toLowerCase();
  return DOC_CALLOUT_TONES.find((candidate) => candidate === tone);
}

/**
 * Parses one language's body. Headings take their anchors from `context.anchor`, so a translation
 * can reuse the English file's.
 */
export function parseDocBody(source: string, context: DocParseContext): ParsedDoc {
  const intro: DocBlock[] = [];
  const sections: DocSection[] = [];
  const anchors: DocAnchor[] = [];
  const links: string[] = [];
  let where = 'before the first section';
  const fail: Fail = (message) => context.fail(`${where}: ${message}`);
  const inlines = (tokens: Token[] | undefined, failure: Fail = fail): DocInline[] => {
    const nodes = parseInlines(tokens, failure);
    collectLinks(nodes, links);
    return nodes;
  };
  const textBlock = (token: Token): DocTextBlock | undefined => {
    if (token.type === 'paragraph') return { kind: 'paragraph', children: inlines(token.tokens) };
    if (!isListToken(token)) return undefined;
    if (token.items.length === 0) return fail('has an empty list.');
    const items = token.items.map((item) => parseListItem(item, fail));
    for (const item of items) collectLinks(item, links);
    return { kind: 'list', ordered: Boolean(token.ordered), items };
  };

  const heading = (token: Tokens.Heading): void => {
    if (!token.raw.startsWith('#')) return fail('uses an underlined heading; write `##` or `###`.');
    if (token.depth !== 2 && token.depth !== 3)
      return fail(`uses a level ${token.depth} heading; only \`##\` and \`###\` are allowed.`);
    const level = token.depth;
    const children = inlines(token.tokens);
    const text = inlineText(children);
    where = `heading “${text}”`;
    const id = context.anchor(anchors.length, level, text);
    anchors.push({ level, id });
    if (level === 2) {
      sections.push({ id, title: children, blocks: [] });
      return;
    }
    const section = sections.at(-1);
    if (!section) return fail('puts a `###` heading before the first `##`.');
    section.blocks.push({ kind: 'heading', id, children });
  };

  const paragraph = (token: Tokens.Paragraph): DocBlock => {
    const parts = token.tokens.filter((part) => !(part.type === 'text' && part.raw.trim() === ''));
    const [only] = parts;
    if (parts.length === 1 && only?.type === 'image') {
      const image = only as Tokens.Image;
      if (image.text.trim() === '') return fail(`gives image ${image.href} no description.`);
      return {
        kind: 'figure',
        image: context.image(image.href),
        alt: image.text.trim(),
        caption: image.title?.trim() || null,
      };
    }
    if (parts.some((part) => part.type === 'image'))
      return fail('puts an image inside text; give it a paragraph of its own.');
    return { kind: 'paragraph', children: inlines(token.tokens) };
  };

  const table = (token: Tokens.Table): DocBlock => {
    if (token.header.length > MAX_TABLE_COLUMNS)
      return fail(`has a table of ${token.header.length} columns; at most ${MAX_TABLE_COLUMNS}.`);
    const cell = (value: Tokens.TableCell): DocInline[] =>
      value.tokens.length === 0 ? [] : inlines(value.tokens);
    return {
      kind: 'table',
      head: token.header.map(cell),
      rows: token.rows.map((row) => row.map(cell)),
    };
  };

  const callout = (token: Tokens.Blockquote): DocBlock => {
    const marker = /^\[!([A-Z]+)\][ \t]*(?:\r?\n|$)/.exec(token.text);
    const tone = marker?.[1] ? calloutTone(marker[1]) : undefined;
    if (!marker || !tone)
      return fail('has a blockquote that is not a `[!NOTE]`, `[!TIP]` or `[!WARNING]` callout.');
    const failure = within(fail, `${tone} callout`);
    const blocks = markdown
      .lexer(token.text.slice(marker[0].length))
      .filter((inner) => inner.type !== 'space')
      .map((inner) => textBlock(inner) ?? failure(`cannot hold a “${inner.type}” block.`));
    if (blocks.length === 0) return failure('is empty.');
    return { kind: 'callout', tone, blocks };
  };

  for (const token of markdown.lexer(source)) {
    if (token.type === 'space') continue;
    if (token.type === 'heading') {
      heading(token as Tokens.Heading);
      continue;
    }
    const target = sections.at(-1)?.blocks ?? intro;
    switch (token.type) {
      case 'paragraph':
        target.push(paragraph(token as Tokens.Paragraph));
        break;
      case 'list':
        target.push(textBlock(token) ?? fail('has a list it cannot read.'));
        break;
      case 'code': {
        const code = token as Tokens.Code;
        if (code.codeBlockStyle === 'indented')
          return fail('uses an indented code block; fence it with three backticks.');
        const info = codeInfo(code.lang ?? '', fail);
        target.push({
          kind: 'code',
          ...info,
          text: code.text,
          lines: highlightDocCode(code.text, info.lang),
        });
        break;
      }
      case 'table':
        target.push(table(token as Tokens.Table));
        break;
      case 'blockquote':
        target.push(callout(token as Tokens.Blockquote));
        break;
      default:
        return fail(`uses unsupported Markdown block “${token.type}”.`);
    }
  }
  if (sections.length === 0 && intro.length === 0) return context.fail('has an empty body.');
  return { body: { intro, sections }, anchors, links };
}
