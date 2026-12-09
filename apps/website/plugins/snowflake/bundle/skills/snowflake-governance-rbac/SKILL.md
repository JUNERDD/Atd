---
name: snowflake-governance-rbac
description: 'Design least-privilege Snowflake RBAC hierarchies, audit Cortex Agent access and model availability, and run Well-Architected Framework assessments.'
license: Apache-2.0
source: https://github.com/Snowflake-Labs/coco-skills
---

# Snowflake RBAC, Governance & Architecture Review

Provides governance, access control, Cortex Agent/model readiness auditing, and Well-Architected Framework review playbooks for Snowflake.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/rbac.md`](references/rbac.md) — Use when designing or refactoring Snowflake RBAC: choosing a role hierarchy, creating database/schema access roles, setting up functional roles, deciding...
- [`references/check-agent-access.md`](references/check-agent-access.md) — Audits all (or selected) Cortex Agents in a Snowflake account. For each agent the skill reads the live specification, extracts every dependency (semantic...
- [`references/check-model-availability.md`](references/check-model-availability.md) — Determines, for one or more Cortex models, whether each is usable in base mode (AI SQL: AI_COMPLETE / SNOWFLAKE.CORTEX.COMPLETE) and in agentic mode (the...
- [`references/well-architected-framework-assessment.md`](references/well-architected-framework-assessment.md) — Use when running a Snowflake Well-Architected Framework (WAF) assessment for a customer account. Three-tier scale: On Track / Needs Improvement / Needs... _(+7 supporting files)_
