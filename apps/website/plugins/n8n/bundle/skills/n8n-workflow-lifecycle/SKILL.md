---
name: n8n-workflow-lifecycle
description: Plan, build, validate, and safely activate n8n workflows by inspecting live node schemas, verifying connections, and running validation checks before publishing changes.
license: Apache-2.0
---

# n8n Workflow Lifecycle

Adapted from [n8n-io/skills](https://github.com/n8n-io/skills) (Apache-2.0 License, Copyright n8n GmbH).

## Grounding in Live Instance Metadata

- Inspect live node types and parameters on the connected n8n instance rather than relying on memorized node schemas, because node versions and parameter names evolve frequently.
- Keep workflow graphs readable with clear node names, bounded branching, and explicit error paths.

## Validate Before Publishing

1. Inspect the full workflow definition and `connections` wiring after creating or updating nodes to confirm every branch connects to the intended input index.
2. Run workflow validation before activating or publishing changes to a production trigger.
3. Verify trigger paths, webhook URLs, and test executions with representative sample payloads before turning a workflow live.
