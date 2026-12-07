import { rustString } from './rust-syntax.mjs';

function message(key, language, localization) {
  const { stringUnit, substitutions, ...unsupported } = localization;
  if (
    Object.keys(unsupported).length ||
    typeof stringUnit?.value !== 'string' ||
    stringUnit.state !== 'translated'
  ) {
    throw new Error(`${key} (${language}): missing translated String Catalog unit`);
  }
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
    other.stringUnit.state !== 'translated' ||
    (one && (typeof one.stringUnit?.value !== 'string' || one.stringUnit.state !== 'translated')) ||
    Object.keys(categories).length
  ) {
    throw new Error(`${key} (${language}): unsupported or untranslated String Catalog plural`);
  }
  const form = (entry) => rustString(stringUnit.value.replace(marker, entry.stringUnit.value));
  return `Message::Plural { one: ${form(one ?? other)}, other: ${form(other)} }`;
}

function mergeCatalogs(catalogs) {
  if (catalogs.length === 0) throw new Error('Expected at least one String Catalog.');
  const merged = Object.create(null);
  for (const catalog of catalogs) {
    if (catalog?.sourceLanguage !== 'en' || !catalog.strings || typeof catalog.strings !== 'object')
      throw new Error('Unexpected String Catalog source locale.');
    for (const [key, entry] of Object.entries(catalog.strings)) {
      if (Object.hasOwn(merged, key))
        throw new Error(`Duplicate String Catalog key across merged catalogs: ${key}`);
      merged[key] = entry;
    }
  }
  return merged;
}

/** @returns {Array<[string, string[]]>} */
export function emitStrings(...catalogs) {
  const strings = mergeCatalogs(catalogs);
  const keys = Object.keys(strings).sort();
  return [
    ['strings_en', 'en'],
    ['strings_zh_hans', 'zh-Hans'],
  ].map(([name, language]) => {
    const blocks = [];
    // A plural entry can expand to seven lines after Rust formatting.
    for (let offset = 0; offset < keys.length; offset += 65) {
      const entries = keys.slice(offset, offset + 65).map((key) => {
        const localization = strings[key]?.localizations?.[language];
        if (!localization) throw new Error(`${key}: missing ${language}`);
        return `(${rustString(key)}, ${message(key, language, localization)}),`;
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
