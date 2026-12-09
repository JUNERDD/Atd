Draft a crisp, reviewer-friendly Pull Request description from the current Git branch compared against its base branch.

1. Determine the base branch from `$ARGUMENTS` if provided; otherwise inspect `git symbolic-ref refs/remotes/origin/HEAD` or fall back to `main`.
2. Inspect `git log --oneline <base>..HEAD` and `git diff --stat <base>...HEAD` (and read key changed hunks when commit messages alone do not explain behavioral changes).
3. Produce a structured PR brief containing:
   - **Title**: concise Conventional Commit or action-oriented summary
   - **Summary**: 2–4 bullets covering what changed and why, grounded strictly in the diff
   - **Key Files & Risk Areas**: notable boundary, schema, concurrency, or migration impacts
   - **Verification**: exact tests/checks observed in the conversation or still needed before merge (never fabricate checks that were not run)
4. Do not push or open a PR unless the user explicitly asks.
