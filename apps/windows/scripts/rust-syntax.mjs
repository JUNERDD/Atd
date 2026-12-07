export function rustString(value) {
  const portable = { '"': '\\"', '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };
  let escaped = '';
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (Object.hasOwn(portable, character)) escaped += portable[character];
    else if (code < 32 || code === 127) escaped += `\\u{${code.toString(16)}}`;
    else escaped += character;
  }
  return `"${escaped}"`;
}

export function variantName(value) {
  const parts = value.split(/[^A-Za-z0-9]/).filter(Boolean);
  const name = parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('');
  return /^[A-Z]/.test(name) && name !== 'Self' ? name : `Value${name}`;
}

const keywords = new Set(
  'as async await break const continue crate dyn else enum extern false fn for gen if impl in let loop match mod move mut pub ref return self static struct super trait true type unsafe use where while yield try'.split(
    ' ',
  ),
);

export function snake(value) {
  const name = value
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .toLowerCase();
  if (!/^[a-z]/.test(name)) return `value_${name}`;
  return keywords.has(name) ? `${name}_` : name;
}
