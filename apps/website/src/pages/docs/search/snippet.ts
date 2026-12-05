/** A run of a result's text, marked where it holds a word the search matched. */
export interface SnippetPart {
  text: string;
  mark: boolean;
}

/** What a result shows of its text: a window around the first match, and whether text is cut. */
export interface Snippet {
  parts: SnippetPart[];
  before: boolean;
  after: boolean;
}

const LEAD = 48;
const LENGTH = 180;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Which characters of `window` some word covers. Finds may overlap: a Chinese query is indexed
 * as overlapping pairs (退出码 as 退出 and 出码), and together they cover the whole word.
 */
function coveredIn(window: string, words: readonly string[]): boolean[] {
  const covered = Array.from({ length: window.length }, () => false);
  for (const word of words) {
    const pattern = new RegExp(escapeRegExp(word), 'giu');
    for (let match = pattern.exec(window); match; match = pattern.exec(window)) {
      covered.fill(true, match.index, match.index + match[0].length);
      pattern.lastIndex = match.index + 1;
    }
  }
  return covered;
}

/**
 * A window of `text` that starts a little before the first matched term and marks every term in
 * it. `terms` are the document's own words that matched (lowercased by the index), so the marks
 * show what fuzzy and prefix matching found, not only what was typed.
 */
export function snippetOf(text: string, terms: readonly string[]): Snippet {
  const flat = text.replace(/\s+/g, ' ').trim();
  const words = [...new Set(terms)].filter(Boolean).sort((a, b) => b.length - a.length);
  const pattern = words.length > 0 ? new RegExp(words.map(escapeRegExp).join('|'), 'giu') : null;
  const first = pattern ? flat.search(pattern) : -1;
  let start = first > LEAD ? first - LEAD : 0;
  // Start on a word boundary where the text has spaces between words.
  if (start > 0) {
    const space = flat.indexOf(' ', start);
    if (space !== -1 && space < first) start = space + 1;
  }
  const end = Math.min(flat.length, start + LENGTH);
  const window = flat.slice(start, end);
  const covered = coveredIn(window, words);
  // One part per run of covered or uncovered characters, so finds that touch read as one mark.
  const parts: SnippetPart[] = [];
  for (let from = 0; from < window.length;) {
    let to = from + 1;
    while (to < window.length && covered[to] === covered[from]) to += 1;
    parts.push({ text: window.slice(from, to), mark: covered[from] ?? false });
    from = to;
  }
  return { parts, before: start > 0, after: end < flat.length };
}
