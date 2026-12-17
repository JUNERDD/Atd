import { LANGUAGE_CODES, resolveLanguage, type AppLanguage } from '../client/settings-contract';

/** Language names are endonyms: each option is written in its own language. */
export const LANGUAGE_NAMES: Record<AppLanguage, string> = {
  en: 'English',
  'zh-CN': '简体中文',
};

export const LANGUAGE_OPTIONS = LANGUAGE_CODES.map((code) => ({
  code,
  name: LANGUAGE_NAMES[code],
}));

export function initialLanguage(): AppLanguage {
  return resolveLanguage(navigator.language);
}

/** Keep the original tag for recognition and installation. Only localize its display label. */
export function languageName(tag: string, locale: string) {
  try {
    const language = new Intl.Locale(tag.replaceAll('_', '-'));
    let displayTag = language.baseName;
    if (language.region === 'CN') {
      const script = language.script ?? (language.language === 'zh' ? 'Hans' : undefined);
      displayTag = script ? `${language.language}-${script}` : language.language;
    }
    return new Intl.DisplayNames(locale, { type: 'language' }).of(displayTag) ?? tag;
  } catch {
    return tag;
  }
}
