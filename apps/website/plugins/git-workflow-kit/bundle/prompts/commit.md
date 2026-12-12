Draft a Conventional Commit message strictly from the currently staged Git changes.

1. Run `git diff --cached --stat` and `git diff --cached` (do NOT stage unstaged files, do NOT inspect unstaged diffs, and do NOT run `git commit` unless the user explicitly asks you to commit).
2. If nothing is staged, say so clearly and stop.
3. Choose the single most accurate Conventional Commit type (`feat`, `fix`, `refactor`, `perf`, `docs`, `test`, `build`, `ci`, `chore`, `style`) and optional short scope based on the staged diff.
4. Keep the subject line imperative, lowercase after the colon, and under 72 characters. Include a concise body with bullet points only when the why or cross-file impact is non-obvious.
5. Respect any extra guidance provided here: $ARGUMENTS
