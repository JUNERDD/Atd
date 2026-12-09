Analyze the current Git working tree and propose a clean plan to split the changes into independent, atomic local commits.

1. Inspect `git status --short` and `git diff --stat` (plus `git diff --cached --stat` if anything is already staged).
2. Group modified and untracked files by cohesive purpose (for example: schema/contract updates, core implementation, tests, docs, or unrelated cleanup). Flag any single file that mixes multiple concerns and requires hunk-level staging (`git add -p`).
3. Present an ordered sequence of batches where each batch leaves the repository logically consistent and buildable, with:
   - Exact file paths or hunks to stage
   - Proposed Conventional Commit subject and brief rationale
4. Do not stage, commit, or push until the user confirms which batches to execute.
5. Apply any grouping preferences provided here: $ARGUMENTS
