---
name: snowflake-migrations
description: 'Migrate SnowSQL scripts, RDS PostgreSQL, Spark/PySpark, and Data Clean Rooms to Snowflake, perform safe database swaps, and validate messy migrations.'
license: Apache-2.0
source: https://github.com/Snowflake-Labs/coco-skills
---

# Snowflake Migrations (SnowSQL, Postgres, Spark & DCR)

Covers end-to-end Snowflake migration workflows: SnowSQL CLI migration, RDS Postgres migration, Spark/Snowpark migration, Data Clean Room v1-to-v2, database swaps, and validation.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/migrate-snowsql.md`](references/migrate-snowsql.md) — Analyzes a SnowSQL project without editing it. When the host can submit a plan for approval, that plan is the migration plan: approving it rewrites the... _(+6 supporting files)_
- [`references/migrate-rds-postgres.md`](references/migrate-rds-postgres.md) — Use when assessing an AWS RDS for PostgreSQL database for migration to Snowflake Postgres, preparing a maintenance-window migration runbook, or validating a... _(+5 supporting files)_
- [`references/spark-migration.md`](references/spark-migration.md) — Migrate Spark scripts and notebooks to Snowflake. Routes to one of two bundled conversion paths and orchestrates the post-conversion pipeline. **Default... _(+4 supporting files)_
- [`references/dcr-v1-to-v2.md`](references/dcr-v1-to-v2.md) — Use when migrating a Snowflake Data Clean Room from V1 (SAMOOHA Provider/Consumer API) to V2 (Collaboration API). Discovers V1 setup via introspection...
- [`references/swap-databases.md`](references/swap-databases.md) — Swap the names of two Snowflake databases safely with object sync and grant mirroring. Also handles read-only databases by redirecting dependent objects...
- [`references/messy-migration-validation.md`](references/messy-migration-validation.md) — Validate data marts rebuilt during a messy (not lift-and-shift) migration against a baseline modeled from the legacy system: profile, build a baseline,... _(+1 supporting files)_
