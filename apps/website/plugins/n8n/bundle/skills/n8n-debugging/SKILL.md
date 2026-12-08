---
name: n8n-debugging
description: Diagnose failing or misbehaving n8n workflows systematically by inspecting execution traces, node parameter schemas, connection wiring, and item-pairing expressions.
license: Apache-2.0
---

# n8n Workflow Debugging

Adapted from [n8n-io/skills](https://github.com/n8n-io/skills) (Apache-2.0 License, Copyright n8n GmbH).

## Systematic Triage Order

1. **Execution trace**: Inspect the failing execution first to locate the exact node, input payload, and error message rather than guessing from workflow names.
2. **Parameter validation**: Compare the failing node's configuration against live node type definitions to catch type mismatches, missing required fields, or deprecated options.
3. **Connection wiring**: Verify branch outputs (IF, Switch, Merge input indexes, and Error Trigger paths) to ensure data reaches the expected downstream node.
4. **Data and item pairing**: When downstream `$json` fields evaluate to `null` after an intermediate node replaces payloads, reference the stable upstream node explicitly (`$('Node Name').item.json.field`). After Aggregate, Split Out, or Execute Once steps where automatic item pairing breaks, use explicit lookups (`$input.all().find(...)`) or a Merge anchor.

## Root-Cause Verification

- Confirm upstream API errors against the external service's response body before modifying downstream transformation nodes.
- Re-run a bounded test execution after each targeted fix to confirm the entire path succeeds cleanly.
