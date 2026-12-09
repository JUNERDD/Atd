---
name: en-zh-localization
description: Craft natural, idiomatic English and Simplified Chinese product copy for UI strings, onboarding flows, release notes, error messages, and documentation while protecting placeholders, terminology consistency, and layout constraints. Use when localizing software interfaces or bilingual business writing.
---

# EN ↔ ZH Product Localization

Produce native-quality English and Simplified Chinese copy that reads as if originally authored in the target language.

## Register by Surface

- **Buttons & Menu Actions**: Verb-first, crisp, 1–4 words in EN or 2–6 characters in ZH (e.g., `Save changes` ↔ `保存更改`, `Dismiss` ↔ `关闭`, `Allow once` ↔ `允许一次`). Avoid redundant `进行` / `操作` filler nouns in Chinese buttons.
- **Error Messages & Confirmations**: State what happened and what the user can do next in plain, calm language. Avoid blaming the user or leaking raw internal stack jargon unless showing technical diagnostics.
- **Tooltips & Aria Labels**: Keep them concise and parallel to the visual control's action; do not translate shortcut chords (`⌘K`, `Shift+Tab`).
- **Release Notes & Marketing Copy**: Lead with user value, not internal implementation nouns. Break long English subordinate clauses into clean, punchy Chinese clauses rather than stacked `的…的…` chains.

## Strict Preservation Rules

1. **Placeholders & Markup**: Copy every variable token (`%s`, `%d`, `{name}`, `$1`, `${key}`, ICU plural blocks, HTML tags, Markdown links) verbatim. Never translate variable identifiers inside braces.
2. **Untranslated Technical Tokens**: Keep provider/brand names, model IDs, CLI binaries, flags (`--force-with-lease`), file paths, HTTP headers, and environment variable names verbatim.
3. **Typography & Punctuation**:
   - In Simplified Chinese prose, use Chinese punctuation (`，。、：；！？（）“”`) and avoid mixing half-width commas/colons into Chinese sentences.
   - Maintain clean spacing between CJK characters and inline Latin words/numbers when matching the repository's existing house style; never add spaces next to full-width punctuation.
4. **Glossary Consistency**: Before translating new strings in a repository, scan existing locale files to match established translations for recurring product terms (e.g., workspace, task, automation, extension, panel).
