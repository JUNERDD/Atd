---
name: git-craft
description: Practical Git workflow discipline for atomic Conventional Commits, safe history updates, worktree isolation, conflict resolution, and regression bisecting. Use when organizing commits, preparing pull requests, rebasing branches, recovering from Git mistakes, or investigating history.
---

# Git Craft

Apply disciplined, reversible Git practices that keep history readable and protect collaborators' work.

## Core Principles

1. **Reversible before destructive**: Before rewriting history (`rebase`, `reset`, `amend`, `checkout --`), verify `git status` and create a safety tag or backup branch (`git branch backup/<name>`) whenever work is not already pushed.
2. **Scoped staging**: Inspect `git diff --cached` before every commit. When one file holds multiple logical changes, stage hunks selectively with `git add -p` instead of committing mixed concerns together.
3. **Never rewrite shared history silently**: On personal feature branches after a rebase, use `git push --force-with-lease` rather than `--force`. Never force-push or push directly to `main`/`master` unless explicitly authorized.

## Conventional Commits

Format: `<type>(<optional-scope>): <imperative lowercase summary>` (<= 72 chars).

- `feat`: user-visible capability or new API surface
- `fix`: bug or behavioral regression fix
- `refactor`: structural change with no behavioral change
- `perf`, `test`, `docs`, `build`, `ci`, `chore`, `style`: matching narrow scopes

Use the body to capture _why_ the change was needed, non-obvious invariants, and breaking changes—not a file-by-file paraphrase of the diff.

## Parallel Work with Worktrees

When investigating a separate branch or running parallel edits without disturbing the current working tree:

- Create an isolated worktree: `git worktree add ../wt-<topic> -b <branch> <base>`
- Verify merged changes are fully contained in the target branch before pruning: `git worktree remove <path>` and `git branch -d <branch>`.

## Diagnosing Regressions with Bisect

When a bug appeared between a known-good commit and `HEAD`:

- Start cleanly with `git bisect start HEAD <good-ref>`
- Automate when a deterministic test command exists: `git bisect run <test-command>` (exit 0 = good, 1–124/126–127 = bad, 125 = skip unbuildable commit)
- Always finish with `git bisect reset` to return to the original branch.

## Pre-Push Checklist

- `git status --short` has no stray untracked files or conflict markers.
- `git diff <base>...HEAD --stat` matches intended scope only.
- Relevant build, lint, and tests were run against the final committed tree.
