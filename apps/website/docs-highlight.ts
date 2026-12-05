import { codeToTokens, tokenNames, type Lang } from '@pierre/highlights';
import { cssVariables } from '@pierre/highlights/themes';
import type { DocCodeRole, DocCodeRun } from './src/content/docs-schema.ts';

/**
 * Build-time syntax highlighter for doc code blocks, running only in Node (`docs-markdown.ts`).
 * Maps every `@pierre/highlights` token name to one of the 19 semantic `DocCodeRole` values (or
 * `undefined` for default foreground) and emits compact coalesced runs so neither the library nor
 * its WebAssembly runtime ever reaches the browser.
 */

const ROLE_GROUPS: ReadonlyArray<readonly [DocCodeRole | undefined, readonly string[]]> = [
  [
    undefined,
    ['none', 'background', 'foreground', 'embedded', 'emphasis', 'emphasis-strong', 'text-jsx'],
  ],
  [
    'keyword',
    [
      'keyword',
      'keyword-control',
      'keyword-declaration',
      'keyword-import',
      'keyword-jsdoc',
      'preproc',
      'punctuation-special',
      'link-uri',
    ],
  ],
  ['string', ['string', 'text-literal']],
  ['string-escape', ['string-escape', 'string-special']],
  ['string-regex', ['string-regex']],
  ['number', ['number', 'boolean']],
  ['constant', ['constant', 'constant-builtin', 'string-special-symbol', 'variant']],
  ['function', ['function', 'function-definition', 'function-method', 'selector-id']],
  [
    'type',
    [
      'type',
      'type-builtin',
      'type-class',
      'type-jsdoc',
      'constructor',
      'enum',
      'tag-component-jsx',
    ],
  ],
  ['variable', ['variable', 'variable-jsdoc', 'property', 'property-json-key']],
  ['variable-special', ['variable-special', 'label', 'namespace']],
  ['parameter', ['variable-parameter']],
  ['attribute', ['attribute', 'attribute-jsx', 'selector-class']],
  ['tag', ['tag', 'tag-doctype', 'tag-jsx', 'selector', 'title']],
  ['operator', ['operator', 'keyword-operator', 'selector-pseudo']],
  ['primary', ['primary', 'link-text']],
  ['comment', ['comment', 'comment-doc', 'hint', 'predictive']],
  [
    'punctuation',
    [
      'punctuation',
      'punctuation-bracket',
      'punctuation-bracket-html',
      'punctuation-bracket-jsx',
      'punctuation-delimiter',
      'punctuation-delimiter-html',
      'punctuation-delimiter-jsx',
      'punctuation-list-marker',
      'punctuation-markup',
    ],
  ],
  ['diff-plus', ['diff-plus']],
  ['diff-minus', ['diff-minus']],
];

const TOKEN_ROLES = new Map<string, DocCodeRole | undefined>(
  ROLE_GROUPS.flatMap(([role, keys]) => keys.map((key) => [key, role] as const)),
);

for (const name of tokenNames) {
  const key = name.replace(/[._]/g, '-');
  if (!TOKEN_ROLES.has(key)) {
    throw new Error(`Unmapped @pierre/highlights token: ${name} (${key}).`);
  }
}

const VAR_PREFIX = 'var(--hls-';
const VAR_SUFFIX = ')';

function resolveRole(color: string | undefined): DocCodeRole | undefined {
  if (color === undefined) return undefined;
  if (!color.startsWith(VAR_PREFIX) || !color.endsWith(VAR_SUFFIX)) {
    throw new Error(`Unexpected @pierre/highlights color value: ${color}.`);
  }
  const key = color.slice(VAR_PREFIX.length, -VAR_SUFFIX.length);
  if (!TOKEN_ROLES.has(key)) {
    throw new Error(`Unknown @pierre/highlights token key: ${key}.`);
  }
  return TOKEN_ROLES.get(key);
}

/**
 * Tokenizes a doc code block's `text` for `lang` into lines of coalesced `DocCodeRun` entries.
 * Plain `text` blocks split into bare strings without invoking the lexer; every highlighted block
 * is verified to reconstruct `text` verbatim.
 */
export function highlightDocCode(text: string, lang: string): DocCodeRun[][] {
  if (lang === 'text') {
    return text.split('\n').map((line) => (line.length > 0 ? [line] : []));
  }

  const { tokens } = codeToTokens(text, { lang: lang as Lang, theme: cssVariables });
  const lines: DocCodeRun[][] = tokens.map((line) => {
    const runs: DocCodeRun[] = [];
    let currentTok: DocCodeRole | undefined;
    let currentStyle = 0;
    let currentText = '';

    const flush = () => {
      if (currentText.length === 0) return;
      if (currentTok === undefined && currentStyle === 0) {
        runs.push(currentText);
      } else {
        const run: { text: string; tok?: DocCodeRole; style?: number } = { text: currentText };
        if (currentTok !== undefined) run.tok = currentTok;
        if (currentStyle !== 0) run.style = currentStyle;
        runs.push(run);
      }
      currentText = '';
    };

    for (const token of line) {
      if (token.content.length === 0) continue;
      const tok = resolveRole(token.color);
      const style = (token.fontStyle ?? 0) & 3;
      if (currentText.length > 0 && (tok !== currentTok || style !== currentStyle)) {
        flush();
      }
      currentTok = tok;
      currentStyle = style;
      currentText += token.content;
    }
    flush();
    return runs;
  });

  const reconstructed = lines
    .map((line) => line.map((run) => (typeof run === 'string' ? run : run.text)).join(''))
    .join('\n');
  if (reconstructed !== text) {
    throw new Error(`Highlighted ${lang} code block did not reconstruct source text verbatim.`);
  }

  return lines;
}
