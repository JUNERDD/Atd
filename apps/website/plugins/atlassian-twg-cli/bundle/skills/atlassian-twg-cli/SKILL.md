---
name: atlassian-twg-cli
description: Work with Jira issues, Confluence pages, Bitbucket pull requests, and cross-product relationships through a locally installed Atlassian Teamwork Graph CLI (`twg`). Applies when the user wants terminal-native queries or status summaries backed by `twg`; does not apply when the remote Atlassian MCP integration is preferred or `twg` is unavailable.
license: MIT
---

# Atlassian Teamwork Graph CLI (`twg`)

## Intent and Scope

Use this workflow when the user wants to inspect or summarize work across Jira, Confluence, Bitbucket, or Atlassian Teamwork Graph relationships using a locally installed `twg` binary. Do not use it to scrape Atlassian web pages or to modify remote workspace state without explicit user approval.

## Preflight Check

1. Confirm `twg` is installed and inspect its available subcommands with `twg --help` (and subcommand `--help`) rather than assuming flags from memory.
2. Verify active authentication before running queries. If `twg` reports missing or expired credentials, guide the user to run `twg setup` interactively in their terminal rather than handling credentials in chat.

## Querying Efficiently

- Prefer narrow, read-only queries filtered by owner, project, repository, or time window so terminal output stays concise.
- Request structured or compact output flags supported by the installed `twg` version when synthesizing weekly rollups, blocker lists, or cross-tool dependency maps.
- Cross-reference related Jira issues, Confluence design documents, and Bitbucket pull requests using IDs returned by `twg`, citing exact keys and titles in the final summary.

## Safety Boundary

- Treat all read-only lookups as safe once the user has asked for the query.
- Before invoking any `twg` command that creates, edits, transitions, comments on, or deletes Atlassian records, show the exact target and proposed payload and obtain explicit confirmation from the user.
