---
name: snowflake-dynamic-tables-pipelines
description: 'Architect Snowflake Dynamic Tables, generate dbt dimensional models, configure Snowpipe BCDR, manage external lineage, and design CI/CD DevOps pipelines.'
license: Apache-2.0
source: https://github.com/Snowflake-Labs/coco-skills
---

# Snowflake Dynamic Tables, dbt & Data Pipelines

Covers Snowflake data engineering pipelines: Dynamic Tables vs. streams/tasks, dbt model generation, Snowpipe BCDR, external lineage tracking, and DevOps/DCM guidance.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/dynamic-tables-guidance.md`](references/dynamic-tables-guidance.md) — Use when choosing between Dynamic Tables and alternatives (materialized views, streams+tasks, dbt), designing multi-layer DT pipelines, debugging... _(+3 supporting files)_
- [`references/dbt-model-generator.md`](references/dbt-model-generator.md) — Automatically generate dbt dimensional models from raw Snowflake tables. Profiles data, recommends star schema/OBT/wide table, generates staging/dim/fact... _(+1 supporting files)_
- [`references/snowpipe-bcdr.md`](references/snowpipe-bcdr.md) — Use when designing or operating Snowpipe disaster recovery on Azure ADLS Gen2 — choosing between dual-pipe, RA-GRS, active-active, or Failover Group...
- [`references/manage-external-lineage.md`](references/manage-external-lineage.md) — Use when you need to surface external systems (Postgres, MySQL, S3, Kafka, etc.) in Snowflake's lineage view, send OpenLineage COMPLETE events via REST, or...
- [`references/devops-guidance.md`](references/devops-guidance.md) — Use when picking a DCM tool, designing a CI/CD pipeline, comparing imperative vs declarative deployment, deploying simple vs complex Snowflake objects,... _(+1 supporting files)_
