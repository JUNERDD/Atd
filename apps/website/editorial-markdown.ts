import { Marked, type Token, type Tokens } from 'marked';
import markedCjkFriendly from 'marked-cjk-friendly';
import type { BlogInline } from './src/content/blog-schema.ts';

/**
 * The inline Markdown subset the blog and the docs share, parsed at build time in Node.
 *
 * `marked` runs only while Vite loads the content's virtual modules (`blog-content.ts`,
 * `docs-content.ts`): the client receives small serializable `BlogInline` trees and renders React
 * elements directly, with no parser in the browser and no `dangerouslySetInnerHTML`.
 *
 * `marked-cjk-friendly` fixes CommonMark flanking delimiter rules when `**bold**` or `*italic*`
 * sits next to Chinese quotation marks or parentheses without surrounding spaces.
 */
export const markdown = new Marked(markedCjkFriendly(), { gfm: true, breaks: false });

/** Reports a content error and stops the build; the caller has already named the file and place. */
export type Fail = (message: string) => never;

export function isAllowedHref(href: string): boolean {
  if (/^https?:\/\/\S+$/i.test(href)) return true;
  if (href.startsWith('/') && !href.startsWith('//')) return true;
  if (href.startsWith('#') && href.length > 1) return true;
  return false;
}

function tokenText(token: Token, fail: Fail): string {
  if ('text' in token && typeof token.text === 'string') return token.text;
  return fail(`expected text on Markdown token “${token.type}”.`);
}

function mergeText(nodes: BlogInline[]): BlogInline[] {
  const merged: BlogInline[] = [];
  for (const node of nodes) {
    const previous = merged.at(-1);
    if (typeof node === 'string' && typeof previous === 'string') {
      merged[merged.length - 1] = previous + node;
    } else if (node !== '') {
      merged.push(node);
    }
  }
  return merged;
}

/**
 * Parses inline tokens into `BlogInline` nodes: text, `**bold**`, `*italic*`, `` `code` `` and
 * links whose URL `isAllowedHref` accepts. Anything else fails, through `fail`.
 */
export function parseInlines(
  tokens: Token[] | undefined,
  fail: Fail,
  insideLink = false,
): BlogInline[] {
  if (!tokens || tokens.length === 0) return fail('has empty inline content.');
  const out: BlogInline[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
        if (token.tokens && token.tokens.length > 0) {
          out.push(...parseInlines(token.tokens, fail, insideLink));
        } else {
          out.push(tokenText(token, fail));
        }
        break;
      case 'escape':
        out.push(tokenText(token, fail));
        break;
      case 'strong':
        out.push({ kind: 'strong', children: parseInlines(token.tokens, fail, insideLink) });
        break;
      case 'em':
        out.push({ kind: 'em', children: parseInlines(token.tokens, fail, insideLink) });
        break;
      case 'codespan': {
        const text = tokenText(token, fail);
        if (text.length === 0) return fail('has an empty code span.');
        out.push({ kind: 'code', text });
        break;
      }
      case 'link': {
        if (insideLink) return fail('cannot nest a link inside another link.');
        const rawHref = 'href' in token && typeof token.href === 'string' ? token.href : '';
        const href = rawHref.trim();
        if (!isAllowedHref(href)) {
          return fail(`has disallowed link URL “${rawHref}” (use https://, http://, /, or #).`);
        }
        out.push({ kind: 'link', href, children: parseInlines(token.tokens, fail, true) });
        break;
      }
      default:
        return fail(`uses unsupported inline Markdown token “${token.type}”.`);
    }
  }
  const merged = mergeText(out);
  if (merged.length === 0) return fail('has empty inline content.');
  return merged;
}

/** A flat list item: exactly one paragraph of inline content, no checkbox, no sublist. */
export function parseListItem(item: Tokens.ListItem, fail: Fail): BlogInline[] {
  if (item.task) return fail('task list checkboxes are not supported.');
  const blocks = item.tokens.filter((token) => token.type !== 'space');
  if (blocks.some((token) => token.type === 'list')) {
    return fail('nested sublists are not supported.');
  }
  if (blocks.length !== 1) return fail('each list item must be a single paragraph.');
  const [only] = blocks;
  if (!only || (only.type !== 'paragraph' && only.type !== 'text')) {
    return fail(`list item uses unsupported Markdown block token “${only?.type ?? 'empty'}”.`);
  }
  return parseInlines(only.tokens ?? [only], fail);
}

export function isListToken(token: Token): token is Tokens.List {
  return token.type === 'list' && 'items' in token && Array.isArray(token.items);
}

/** The plain text of inline nodes, for labels such as a contents entry or an anchor. */
export function inlineText(nodes: readonly BlogInline[]): string {
  return nodes
    .map((node) => {
      if (typeof node === 'string') return node;
      if (node.kind === 'code') return node.text;
      return inlineText(node.children);
    })
    .join('');
}
