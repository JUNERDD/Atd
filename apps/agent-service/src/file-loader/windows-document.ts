import { flatDocument } from './document.js';
import { decodeXml, isElement, parseXml, textValue, xmlEntry, type XmlNode } from './xml.js';
import { unzipBounded } from './zip.js';

const XML_OMIT = new Set([
  'binData',
  'docOleData',
  'binaryData',
  'binary-data',
  'del',
  'delText',
  'instrText',
  'annotation',
  'note',
  'tracked-changes',
]);

/** Flatten paragraphs in document order, retaining runs, explicit spaces, tabs and breaks. */
function xmlText(bytes: Uint8Array, odt: boolean): string {
  const root = odt
    ? xmlEntry(
        unzipBounded(bytes, (entry) => entry.name === 'content.xml'),
        'content.xml',
      )
    : parseXml(decodeXml(bytes));
  if (!root) throw new Error('Missing document content.');
  const output: string[] = [];
  function visit(node: XmlNode, body: boolean, paragraph: boolean) {
    if (!isElement(node)) {
      const text = textValue(node);
      if (body && paragraph && text) output.push(text);
      return;
    }
    if (XML_OMIT.has(node.localName)) return;
    body ||= node.localName === 'body';
    const block = body && (node.localName === 'p' || node.localName === 'h');
    paragraph ||= block;
    if (body && paragraph) {
      if (node.localName === 'tab') {
        output.push('\t');
        return;
      }
      if (node.localName === 'line-break' || node.localName === 'br') {
        output.push('\n');
        return;
      }
      if (odt && node.localName === 's') {
        const count = Number(node.getAttribute('text:c') || 1);
        output.push(
          ' '.repeat(Number.isSafeInteger(count) && count > 0 ? Math.min(count, 1024) : 1),
        );
        return;
      }
    }
    for (const child of Array.from(node.childNodes)) visit(child, body, paragraph);
    if (block) output.push('\n');
  }
  visit(root, false, false);
  return output.join('');
}

const OMIT = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'objdata',
  'header',
  'footer',
  'filetbl',
  'listtable',
  'listoverridetable',
  'fldinst',
  'datastore',
  'themedata',
  'xmlnstbl',
  'generator',
]);
const SYMBOL: Record<string, string> = {
  par: '\n',
  line: '\n',
  tab: '\t',
  lquote: '‘',
  rquote: '’',
  ldblquote: '“',
  rdblquote: '”',
  emdash: '—',
  endash: '–',
  bullet: '•',
  '~': '\u00a0',
  _: '\u2011',
  '\\': '\\',
  '{': '{',
  '}': '}',
};
const CODE_PAGES: Record<number, string> = {
  0: 'windows-1252',
  437: 'windows-1252',
  850: 'windows-1252',
  866: 'ibm866',
  874: 'windows-874',
  932: 'shift_jis',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
  1250: 'windows-1250',
  1251: 'windows-1251',
  1252: 'windows-1252',
  1253: 'windows-1253',
  1254: 'windows-1254',
  1255: 'windows-1255',
  1256: 'windows-1256',
  1257: 'windows-1257',
  1258: 'windows-1258',
  10000: 'macintosh',
  20127: 'windows-1252',
  20866: 'koi8-r',
  21866: 'koi8-u',
  28591: 'iso-8859-1',
  54936: 'gb18030',
  65001: 'utf-8',
};

function rtfCharset(codepage: number): string {
  const candidate = Number.isSafeInteger(codepage)
    ? (CODE_PAGES[codepage] ?? `windows-${codepage}`)
    : 'windows-1252';
  try {
    new TextDecoder(candidate);
    return candidate;
  } catch {
    return 'windows-1252';
  }
}

function decodeBytes(bytes: number[], charset: string): string {
  const input = Uint8Array.from(bytes);
  try {
    return new TextDecoder(charset).decode(input);
  } catch {
    return new TextDecoder('windows-1252').decode(input);
  }
}

/** Interpret RTF groups, destinations, codepages and Unicode fallback characters without a native reader. */
function rtfText(bytes: Uint8Array): string {
  const source = Buffer.from(bytes).toString('latin1');
  const token = /[{}]|\\(?:'([a-f\d]{2})|([a-z]+)(-?\d+)? ?|([\s\S]))|[^{}\\]+/giy;
  let state = { hidden: false, skip: 1, charset: 'windows-1252' };
  const stack: (typeof state)[] = [];
  const output: string[] = [];
  let pending: number[] = [];
  let fallback = 0;
  function flush() {
    if (pending.length) output.push(decodeBytes(pending, state.charset));
    pending = [];
  }
  while (token.lastIndex < source.length) {
    const match = token.exec(source);
    if (!match) throw new Error('Malformed RTF control word.');
    const [value, hex, word, digits, symbol] = match;
    if (value === '{' || value === '}') {
      flush();
      fallback = 0;
      if (value === '{') {
        if (stack.length > 1024) throw new Error('Too many nested RTF groups.');
        stack.push(state);
        state = { ...state };
      } else {
        const parent = stack.pop();
        if (!parent) throw new Error('Unbalanced RTF group.');
        state = parent;
      }
      continue;
    }
    const number = Number(digits);
    if (word === 'bin') {
      if (!Number.isSafeInteger(number) || number < 0 || number > source.length - token.lastIndex)
        throw new Error('Malformed RTF binary data.');
      token.lastIndex += number;
      continue;
    }
    if (state.hidden) continue;
    if (symbol === '*' || (word && OMIT.has(word))) {
      flush();
      state.hidden = true;
      continue;
    }
    if (hex) {
      if (fallback > 0) fallback--;
      else pending.push(Number.parseInt(hex, 16));
      continue;
    }
    if (!word && !symbol) {
      const text = value.replace(/[\r\n]/g, '');
      const skip = Math.min(fallback, text.length);
      fallback -= skip;
      for (let index = skip; index < text.length; index++) pending.push(text.charCodeAt(index));
      continue;
    }
    flush();
    if (word === 'ansicpg') state.charset = rtfCharset(number);
    else if (word === 'uc') state.skip = Math.min(255, Math.max(0, number));
    else if (word === 'u') {
      output.push(String.fromCharCode(number & 0xffff));
      fallback = state.skip;
    } else if (fallback > 0) fallback--;
    else {
      const literal = SYMBOL[word ?? symbol ?? ''];
      if (typeof literal === 'string') output.push(literal);
    }
  }
  if (stack.length) throw new Error('Unbalanced RTF group.');
  flush();
  return output.join('');
}

export function windowsDocument(
  bytes: Uint8Array,
  format: 'rtf' | 'odt' | 'wordml',
  label: string,
) {
  const text = format === 'rtf' ? rtfText(bytes) : xmlText(bytes, format === 'odt');
  return flatDocument(text, label, 'plain text; formatting and images are omitted', []);
}
