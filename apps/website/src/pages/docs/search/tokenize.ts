const HAN_RUN = /(\p{Script=Han}+)/u;
const HAN_CHAR = /\p{Script=Han}/gu;

/**
 * A run of Chinese characters as its overlapping pairs (`安装插件` → `安装`, `装插`, `插件`), or the
 * character alone. Pairs need no dictionary, so a word is found wherever it appears, however a word
 * segmenter would split the sentence around it; a typed single character finds the pairs that
 * start with it through prefix matching.
 */
function hanPairs(run: string): string[] {
  const chars = run.match(HAN_CHAR) ?? [];
  if (chars.length < 2) return chars;
  return chars.slice(1).map((char, index) => `${chars[index]}${char}`);
}

/**
 * Splits text into the terms the docs' search indexes and looks up, the same way for the text and
 * for a query: Chinese runs into pairs, and the rest into words as the language separates them
 * (`Intl.Segmenter`), a word joined by `.`, `_`, `/`, `:` or `@` (`plugin.json`, `plugin_id`) also
 * into its parts.
 */
export function createTokenizer(locale: string): (text: string) => string[] {
  const segmenter = new Intl.Segmenter(locale, { granularity: 'word' });
  return (text) =>
    text.split(HAN_RUN).flatMap((run, index) => {
      // `split` with a capturing group puts the Chinese runs at the odd indexes.
      if (index % 2 === 1) return hanPairs(run);
      return [...segmenter.segment(run)].flatMap(({ segment, isWordLike }) => {
        if (!isWordLike) return [];
        const parts = segment.split(/[._/:@]+/).filter(Boolean);
        return parts.length > 1 ? [segment, ...parts] : [segment];
      });
    });
}
