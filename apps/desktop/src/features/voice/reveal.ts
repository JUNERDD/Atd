import 'streamdown/styles.css';
import './reveal.css';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const separate =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Extended_Pictographic}]/u;
const closing = /^[，。！？；：、…,.!?;:）”’》」』]/u;

export function commonPrefix(a: string, b: string) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (!i) return 0;
  // The recognizer may extend a grapheme, e.g. with a combining mark or skin tone.
  const start = (s: string) =>
    i < s.length ? (graphemes.segment(s).containing(i)?.index ?? i) : i;
  return Math.min(start(a), start(b));
}

/**
 * Streamdown animates Markdown nodes. Here the host is either a plain caption or
 * an editable CodeMirror range. Keep the same timing without parsing any markup.
 * Bound the number of spans for file transcripts and the delay for large deltas.
 */
export function* speechWords(text: string, visible = 0) {
  if (text.length > 4096) {
    yield { from: 0, text, step: undefined };
    return;
  }
  let from = 0;
  let tick = 0;
  let boundary = true;
  const word = (to: number) => {
    const part = text.slice(from, to);
    const step = from < visible || !part.trim() ? undefined : Math.min(8, tick++);
    return { from, text: part, step };
  };
  for (const { segment, index } of graphemes.segment(text)) {
    const single = separate.test(segment);
    const space = /^\s/u.test(segment);
    if (index && (space || single || boundary) && !closing.test(segment)) {
      yield word(index);
      from = index;
    }
    boundary = single || space || closing.test(segment);
  }
  if (from < text.length) yield word(text.length);
}
