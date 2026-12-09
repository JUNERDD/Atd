---
name: notion-workers
description: 'Build, validate, and debug Notion Workers syncs, durable replay-safe workflows, custom blocks, and brokered third-party auth.'
---

# Notion Workers Engineering

Official Notion Cookbook guides for authoring, validating, and debugging Notion Worker sync capabilities, workflows, and OAuth integrations.

## Included Upstream Guides

- **workers-sync** (`references/workers-sync.md`) — Scaffold a new Notion Worker sync capability with pagination and cursor design.
- **workers-sync-guide** (`references/workers-sync-guide.md`) (supporting files in `references/workers-sync-guide/`) — Comprehensive backfill+delta architecture, replace mode, and pagination patterns.
- **workers-sync-validate** (`references/workers-sync-validate.md`) — Audit sync code for cursor advancement, termination, and state bugs.
- **workers-sync-debug** (`references/workers-sync-debug.md`) — Diagnose failing sync runs from logs and cross-reference code.
- **workers-workflow** (`references/workers-workflow.md`) — Scaffold a Notion Worker Workflow with typed triggers and durable steps.
- **workers-workflow-guide** (`references/workers-workflow-guide.md`) — Reference for typed triggers, replay-safe data flow, and idempotent effects.
- **workers-workflow-validate** (`references/workers-workflow-validate.md`) — Review Notion Worker Workflows for trigger typing and retry safety.
- **workers-auth-guide** (`references/workers-auth-guide.md`) — Configure brokered third-party authentication for Notion Workers.
- **workers-custom-blocks** (`references/workers-custom-blocks.md`) — Build interactive UI blocks inside Notion connected to workspace data.

## Workflow Guidance

1. Identify which upstream guide above matches the user's request and read its full instructions in `references/<guide>.md` before creating or updating Notion pages or databases.
2. Use the connected Notion MCP tools to search the workspace first so new pages, databases, and updates respect existing workspace structure and permissions.
3. When referencing supporting templates or schemas, read them from `references/<guide>/` as directed by the guide.
