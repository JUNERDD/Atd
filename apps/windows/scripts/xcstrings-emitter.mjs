import { rustString } from './rust-syntax.mjs';

function message(key, localization) {
  const { stringUnit, substitutions, ...unsupported } = localization;
  if (Object.keys(unsupported).length || typeof stringUnit?.value !== 'string')
    throw new Error(`${key}: unsupported String Catalog localization`);
  if (!substitutions) return `Message::Text(${rustString(stringUnit.value)})`;

  const entries = Object.entries(substitutions);
  if (entries.length !== 1) throw new Error(`${key}: expected a single plural substitution`);
  const [name, substitution] = entries[0];
  const { one, other, ...categories } = substitution.variations?.plural ?? {};
  const marker = `%#@${name}@`;
  if (
    substitution.argNum !== 1 ||
    substitution.formatSpecifier !== 'lld' ||
    !stringUnit.value.includes(marker) ||
    typeof other?.stringUnit?.value !== 'string' ||
    Object.keys(categories).length
  )
    throw new Error(`${key}: unsupported String Catalog plural`);
  const form = (entry) => rustString(stringUnit.value.replace(marker, entry.stringUnit.value));
  return `Message::Plural { one: ${form(one ?? other)}, other: ${form(other)} }`;
}

/** @returns {Array<[string, string[]]>} */
export function emitStrings(catalog) {
  if (catalog.sourceLanguage !== 'en') throw new Error('Unexpected String Catalog source locale.');
  const keys = Object.keys(catalog.strings).sort();
  return [
    ['strings_en', 'en'],
    ['strings_zh_hans', 'zh-Hans'],
  ].map(([name, language]) => {
    const blocks = [];
    // A plural entry can expand to seven lines after Rust formatting.
    for (let offset = 0; offset < keys.length; offset += 65) {
      const entries = keys.slice(offset, offset + 65).map((key) => {
        const localization = catalog.strings[key].localizations?.[language];
        if (!localization) throw new Error(`${key}: missing ${language}`);
        return `(${rustString(key)}, ${message(key, localization)}),`;
      });
      blocks.push(
        [`const CHUNK_${blocks.length + 1}: &[(&str, Message)] = &[`, ...entries, '];'].join('\n'),
      );
    }
    blocks.push(
      `pub(in crate::localization) const CHUNKS: &[&[(&str, Message)]] = &[${blocks.map((_, index) => `CHUNK_${index + 1}`).join(', ')}];`,
    );
    blocks.push(`pub(in crate::localization) const COUNT: usize = ${keys.length};`);
    return [name, blocks];
  });
}
