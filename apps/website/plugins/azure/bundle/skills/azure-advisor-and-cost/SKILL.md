---
name: azure-advisor-and-cost
description: 'Audit Azure Advisor recommendations, FinOps cost optimization, reliability posture, and security compliance across subscriptions.'
---

# Azure Advisor

Prefer Advisor MCP tools over Resource Graph or generic ARM calls.
Reuse supplied scope and identifiers; ask only for missing input.

## Quick reference

Prefer Azure Advisor MCP tools. Use their current schemas for parameters and limits; discover unfamiliar parameters rather than inventing them.

| Intent                                                                                       | Tool                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Counts, totals, breakdowns, or distributions                                                 | `advisor_recommendation_summary`; non-prioritized, with the requested `group-by`                                                                                            |
| Broad priorities: top recommendations/actions, most important, critical, or fix-first advice | `advisor_recommendation_summary`; `prioritized: true` (automatically groups by recommendation type)                                                                         |
| Individual recommendations or affected resources, including status-filtered records          | `advisor_recommendation_list`; no prior summary required; for priority ordering within a known type, pass one `recommendation-type-ids` array entry and `prioritized: true` |
| Complete, dismiss, postpone, or reactivate                                                   | `advisor_recommendation_update`                                                                                                                                             |
| Browse recommendation types                                                                  | `advisor_metadata_list`                                                                                                                                                     |
| Get one type by ID                                                                           | `advisor_metadata_get`                                                                                                                                                      |
| Fix or remediate a recommendation                                                            | `azure-advisor-actionability` skill; it owns remediation tool calls and safeguards                                                                                          |

## Workflow

- For unused-resource discovery, including "what are we paying for that is no longer
  being used", or combined `category=Cost` and `sub-category=IdleResources`, load
  `azure-advisor-cost-optimization` first. It owns scope, sequencing and response templates;
  broad discovery must not skip to resource details.
- Generic/prioritized Cost outside IdleResources, cross-category and other requests stay here.
  Preserve requested filters; never silently add IdleResources.
- Before generic calls or reporting, read [Workflow](references/workflow.md).
- For remediation, load `azure-advisor-actionability`; it owns execution safeguards.

1. Reuse known scope and identifiers. Pass the requested count as `top`: groups for summary, records for list. "Critical" means priority, not an `impact` value.
2. For savings priorities, use `category: "Cost"`. Top retirements use prioritized summary, not list, with `sub-category: "ServiceUpgradeAndRetirement"` and `retirement-date: "le:<yyyy-MM-dd>"` for on-or-before cutoffs.
3. For drill-downs, preserve scope and filters; pass the selected recommendation-type group's actual GUID `key` as the sole entry in list `recommendation-type-ids`. Retain `prioritized: true` after a prioritized summary and add `category: "Cost"` for a Cost type. Do not copy summary `top` to list.
4. If broad priorities require `status` or `tracking-ids`, explain that cross-type ranking is unavailable. Use filtered, non-prioritized list and explicitly label results unranked, not "top". Never silently drop unsupported constraints.
5. Present returned data in server ranking order; disclose errors and truncation. Never count a capped list or filter capped results to simulate a server-side date query.

"Top actions" and "what should I fix first?" ask for prioritization advice, not permission to remediate.

## Safety

Ask for and wait for user confirmation before recommendation-state updates. The actionability skill owns remediation safeguards.
On every model, visibly present results/proposals before dependent questions.
Missing data stays `Unavailable`, not zero.

---

# Azure Cost Optimization

## Quick Reference

| Intent                    | Workflow                                   | Primary tools                                                                              |
| ------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Reduce waste or rightsize | [Optimization](references/optimization.md) | Cost and Resource Graph tools                                                              |
| Review commitments        | [Commitments](references/commitments.md)   | `list_benefit_utilization`, `list_reservation_transactions`, `get_benefit_recommendations` |

## When to Use This Skill

Use for waste, rightsizing, and commitments.

## MCP Tools

Use cost and Resource Graph tools for optimization and benefit tools for
commitments. Validate queries. Fallback: [API mappings](references/tool-fallback.md).

## Workflow

1. Confirm scope, period, currency, and commitment intent.
2. Load only the matching workflow above.
3. Never transform MCP results in a shell or interpreter; request validated
   server-side projection, aggregation, or bounded follow-up queries.
4. Separate measured cost, reported savings, and qualitative opportunities.
5. Recommend changes only; do not delete, resize, purchase, or deploy resources.

## Error Handling

| Error               | Action                                     |
| ------------------- | ------------------------------------------ |
| Access denied       | Name the scope and permission.             |
| Multiple currencies | Group and report each currency separately. |
| Missing evidence    | State the gap; do not invent values.       |
| Server error        | Retry once; then report the trace ID.      |

## Bundled References

Read the matching reference file on demand for detailed upstream guidance:

- [`references/azure-advisor.md`](references/azure-advisor.md) — Azure Advisor reliability, security, operational excellence, and performance recommendations
- [`references/azure-advisor-actionability.md`](references/azure-advisor-actionability.md) — Prioritize and execute actionable Azure Advisor remediations
- [`references/azure-advisor-cost-optimization.md`](references/azure-advisor-cost-optimization.md) — Identify idle and underutilized resources via Azure Advisor
- [`references/cost-analysis.md`](references/cost-analysis.md) — Analyze Azure subscription and resource group spend trends
- [`references/cost-estimation.md`](references/cost-estimation.md) — Estimate pre-deployment monthly Azure costs
- [`references/cost-governance.md`](references/cost-governance.md) — Budgets, tagging policies, and FinOps cost governance guardrails
- [`references/cost-optimization.md`](references/cost-optimization.md) — Rightsizing, reservations, savings plans, and SKU optimization
- [`references/azure-reliability.md`](references/azure-reliability.md) — High availability, zone redundancy, resiliency, and disaster recovery
- [`references/azure-compliance.md`](references/azure-compliance.md) — Security baselines, policy compliance, and RBAC hardening

---

_Adapted from microsoft/azure-skills (MIT License)._
