---
name: pipeline-brief
description: Produce an executive Pipedrive pipeline review by inspecting stages, deal velocity, owner workload, upcoming close dates, and stalled opportunities grounded in live account context.
license: Apache-2.0
---

# Pipedrive Pipeline Brief

Adapted from [pipedrive/pipedrive-skills](https://github.com/pipedrive/pipedrive-skills) (Apache-2.0 License, Copyright Pipedrive).

## Grounding in Account Context

- Retrieve account context first to resolve exact pipeline IDs, stage names, currency codes, user IDs, and timezone settings before querying deals or activities.
- Never guess stage IDs or owner IDs; always map human names to live identifiers returned by the connected workspace.
- Handle transient rate limits or server errors by retrying once briefly rather than assuming the account is disconnected.

## Structuring the Brief

- **Pipeline summary**: Total open count, weighted and unweighted value by stage, and deals expected to close in the requested period.
- **At-risk deals**: Opportunities past expected close date, lacking a scheduled next activity, or sitting idle beyond normal stage duration.
- **Immediate focus**: Concrete follow-ups ordered by revenue impact and close urgency.
