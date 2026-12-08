---
name: deal-triage
description: Evaluate individual or grouped Pipedrive deals by inspecting associated contacts, organizations, notes, emails, and activities to identify next steps and keep CRM records accurate.
license: Apache-2.0
---

# Pipedrive Deal Triage

Adapted from [pipedrive/pipedrive-skills](https://github.com/pipedrive/pipedrive-skills) (Apache-2.0 License, Copyright Pipedrive).

## Reviewing Deal Health

1. Load the deal along with its linked person, organization, recent notes, and open or overdue activities.
2. Check for gaps: missing decision-maker contact, stale close date, empty next activity, or unlogged customer feedback.
3. Recommend targeted updates (stage progression, activity creation, or follow-up note) and confirm field values before applying CRM writes.

## Hygiene Principles

- Keep notes concise and factual, separating verified customer statements from inferred next steps.
- Preserve existing deal values and custom fields unless an explicit change is requested.
