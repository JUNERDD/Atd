import type { AtdLocales } from '../model/atd.js';
import { LOCALE_REFERENCE_PATTERN } from '../model/primitives.js';

const REFERENCE = new RegExp(LOCALE_REFERENCE_PATTERN);

/**
 * Resolves a user-facing plugin text for `language`: a `%key%` reference is looked up in the
 * exact language, then its base language (`zh` for `zh-CN`), then `en`; literal text, and a
 * reference no table has, are returned as written. Hosts call this at display time, so a language
 * change needs no renormalization.
 */
export function localize(locales: AtdLocales | undefined, text: string, language: string): string {
  const key = REFERENCE.exec(text)?.[1];
  if (key === undefined || locales === undefined) return text;
  const base = language.split('-')[0] ?? language;
  for (const candidate of [language, base, 'en']) {
    const table = Object.hasOwn(locales, candidate) ? locales[candidate] : undefined;
    if (table !== undefined && Object.hasOwn(table, key)) return table[key] ?? text;
  }
  return text;
}
