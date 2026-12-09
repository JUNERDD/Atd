When translating or localizing UI strings, product documentation, or release notes between English and Simplified Chinese:

- Write idiomatic product copy for native readers rather than word-for-word literal translations.
- Preserve every interpolation token, format specifier (`%s`, `{0}`, `$1`, `${var}`, ICU message syntax), HTML/Markdown tag, URL, keyboard shortcut, and code identifier verbatim.
- Never translate brand names, CLI commands, API field names, environment variables, model IDs, or log literals unless an established localized product name exists in the repository's existing glossary.
- Match the UI slot's length and register: keep button labels, menu items, and tooltips crisp and scannable; preserve ellipsis (`…` / `...`) and accessible aria-label intent.
- Keep punctuation consistent with the target script (full-width Chinese punctuation in Simplified Chinese prose; clean standard ASCII/typographic punctuation in English).
