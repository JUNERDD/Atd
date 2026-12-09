Audit the repository's i18n locale catalogs for completeness and consistency. Scope hint: $ARGUMENTS

1. Locate all locale JSON, YAML, or string catalog directories in the specified path (or search the workspace for `locales/`, `i18n/`, or `.xcstrings`).
2. Compare key sets across every locale pair against the source language (typically `en`): report missing keys, orphaned extra keys, empty values, and type mismatches (string vs nested object).
3. Compare interpolation placeholders (brace variables, printf specifiers, ICU variables) between source and translated strings and flag any added, renamed, or missing placeholder.
4. Spot-check newly changed components or templates for hardcoded user-facing literals that bypassed the i18n catalog.
5. Output a concise, prioritized report grouped by file with exact key paths—do not edit files unless the user asks you to fix them.
