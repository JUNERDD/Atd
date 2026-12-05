/**
 * A tag-level scan of an HTML document, enough to find the elements a plugin document's assembly
 * rewrites or refuses (assemble.ts) where a browser would find them: comments, doctypes and
 * processing instructions are skipped; raw text (`script`, `style`, `xmp`, `iframe`, `noembed`,
 * `noframes`, `noscript`), escapable raw text (`textarea`, `title`) and `plaintext` hide the tags
 * inside them; script data follows the HTML tokenizer's escaped and double-escaped states, so a
 * `</script>` inside `<!-- <script> … -->` does not end the element. Foreign content (`svg`,
 * `math`) is scanned like HTML.
 *
 * This is author feedback and defence in depth, not the security boundary: the shell serves the
 * assembled document under the view CSP (no network, no frames, inline code only), so a document
 * the scan reads differently from a browser still reaches nothing. Adding an HTML parser would be
 * a new service dependency for a scan this narrow; the tokenizer rules it follows are WHATWG HTML
 * §13.2.5 for the states listed above.
 */

export interface HtmlAttribute {
  /** Lowercase, as the browser matches it. */
  name: string;
  /** Null for an attribute written without a value; character references decoded for checks. */
  value: string | null;
  /** The attribute as written, for a tag the assembly writes again. */
  source: string;
}

export interface HtmlTag {
  /** Lowercase tag name. */
  name: string;
  closing: boolean;
  /** Offsets of the tag's own text, `<` to after `>`. */
  start: number;
  end: number;
  attributes: HtmlAttribute[];
  /**
   * For a start tag whose content is text (raw text, escapable raw text, `plaintext`): the offset
   * of the end tag that closes it, or the document's end when none does.
   */
  textEnd?: number;
}

/** Elements whose content is text up to their own end tag; `plaintext` never ends. */
const TEXT_ELEMENTS = new Set([
  'script',
  'style',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'textarea',
  'title',
  'plaintext',
]);

const WHITESPACE = new Set(['\t', '\n', '\f', '\r', ' ']);
const isWhitespace = (char: string | undefined) => char !== undefined && WHITESPACE.has(char);
const isLetter = (char: string | undefined) => char !== undefined && /^[A-Za-z]$/.test(char);
const ends = (char: string | undefined) => char === undefined || isWhitespace(char) || char === '/';

/** Every start and end tag of `html`, in document order. */
export function scanHtml(html: string): HtmlTag[] {
  const tags: HtmlTag[] = [];
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf('<', index);
    if (open === -1) break;
    const next = html[open + 1];
    if (html.startsWith('<!--', open)) {
      index = commentEnd(html, open + 4);
    } else if (next === '!' || next === '?' || (next === '/' && !isLetter(html[open + 2]))) {
      // A doctype, a processing instruction or a malformed end tag: a bogus comment up to `>`.
      const close = html.indexOf('>', open + 2);
      index = close === -1 ? html.length : close + 1;
    } else if (isLetter(next) || (next === '/' && isLetter(html[open + 2]))) {
      const tag = readTag(html, open);
      tags.push(tag);
      index = tag.textEnd ?? tag.end;
    } else {
      index = open + 1;
    }
  }
  return tags;
}

/** The offset after a comment that starts at `from` (just after `<!--`). */
function commentEnd(html: string, from: number): number {
  // `<!-->` and `<!--->` close at once.
  if (html[from] === '>') return from + 1;
  if (html.startsWith('->', from)) return from + 2;
  const close = html.indexOf('-->', from);
  return close === -1 ? html.length : close + 3;
}

function readTag(html: string, open: number): HtmlTag {
  const closing = html[open + 1] === '/';
  let index = open + (closing ? 2 : 1);
  const nameStart = index;
  while (index < html.length && !ends(html[index]) && html[index] !== '>') index += 1;
  const name = html.slice(nameStart, index).toLowerCase();
  const attributes: HtmlAttribute[] = [];
  while (index < html.length) {
    while (isWhitespace(html[index]) || html[index] === '/') index += 1;
    if (index >= html.length || html[index] === '>') break;
    const { end, ...attribute } = readAttribute(html, index);
    index = end;
    // The first of two same-named attributes wins, as in the browser.
    if (!attributes.some((existing) => existing.name === attribute.name))
      attributes.push(attribute);
  }
  const end = Math.min(index + 1, html.length);
  const tag: HtmlTag = { name, closing, start: open, end, attributes };
  if (!closing && TEXT_ELEMENTS.has(name)) tag.textEnd = textEnd(html, name, end);
  return tag;
}

function readAttribute(html: string, from: number): HtmlAttribute & { end: number } {
  let index = from;
  // An attribute name may begin with `=`; after that, `=` ends it.
  do index += 1;
  while (index < html.length && !ends(html[index]) && html[index] !== '>' && html[index] !== '=');
  const name = html.slice(from, index).toLowerCase();
  let after = index;
  while (isWhitespace(html[after])) after += 1;
  if (html[after] !== '=')
    return { name, value: null, source: html.slice(from, index), end: index };
  index = after + 1;
  while (isWhitespace(html[index])) index += 1;
  const quote = html[index];
  if (quote === '"' || quote === "'") {
    const close = html.indexOf(quote, index + 1);
    const stop = close === -1 ? html.length : close;
    const end = Math.min(stop + 1, html.length);
    const value = decodeEntities(html.slice(index + 1, stop));
    return { name, value, source: html.slice(from, end), end };
  }
  const start = index;
  while (index < html.length && !isWhitespace(html[index]) && html[index] !== '>') index += 1;
  const value = decodeEntities(html.slice(start, index));
  return { name, value, source: html.slice(from, index), end: index };
}

/** Where the text of a text element opened before `from` ends. */
function textEnd(html: string, name: string, from: number): number {
  if (name === 'plaintext') return html.length;
  if (name === 'script') return scriptTextEnd(html, from);
  const pattern = new RegExp(`</${name}[\\t\\n\\f\\r />]`, 'gi');
  pattern.lastIndex = from;
  const found = pattern.exec(html);
  return found ? found.index : html.length;
}

const SCRIPT_TAG = /^<(\/?)script[\t\n\f\r />]/i;

/**
 * Script data: `<!--` enters the escaped state and `-->` leaves it; inside it, `<script` enters
 * the double-escaped state, where `</script` only returns to escaped. `</script` ends the element
 * in the other two states.
 */
function scriptTextEnd(html: string, from: number): number {
  let state: 'data' | 'escaped' | 'double' = 'data';
  for (let index = from; index < html.length; index += 1) {
    const char = html[index];
    if (char === '>' && state !== 'data' && html[index - 1] === '-' && html[index - 2] === '-') {
      state = 'data';
    } else if (char === '<') {
      if (state === 'data' && html.startsWith('<!--', index)) {
        state = 'escaped';
        index += 3;
        continue;
      }
      const tag = SCRIPT_TAG.exec(html.slice(index, index + 9));
      if (!tag) continue;
      if (tag[1] === '/') {
        if (state !== 'double') return index;
        state = 'escaped';
      } else if (state === 'escaped') {
        state = 'double';
      }
    }
  }
  return html.length;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  colon: ':',
  sol: '/',
  tab: '\t',
  newline: '\n',
};

/**
 * Character references in an attribute value, as far as a URL check needs them: numeric ones and
 * the named ones that can spell a scheme or a path (`&colon;`, `&sol;`). Others stay as written.
 */
function decodeEntities(value: string): string {
  if (!value.includes('&')) return value;
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);?/gi, (whole, body: string) => {
    if (body[0] !== '#') return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
    const code =
      body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : Number(body.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�';
  });
}
