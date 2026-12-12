---
name: cockroachdb-diagnostics
description: 'Triage live SQL activity, profile statement and transaction fingerprints, inspect range distribution and table statistics, monitor jobs, and assess schema-change risk.'
license: Apache-2.0
source: https://github.com/cockroachdb/claude-plugin
---

# CockroachDB Diagnostics & Hotspot Analysis

Provides deep CockroachDB observability and diagnostic workflows for live SQL triage, fingerprints, range hotspots, table statistics, background jobs, and schema-change storage risk.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/analyzing-range-distribution.md`](references/analyzing-range-distribution.md) — Analyzes CockroachDB range distribution across tables and indexes using SHOW RANGES to identify range count, size patterns, leaseholder placement, and... _(+2 supporting files)_
- [`references/analyzing-schema-change-storage-risk.md`](references/analyzing-schema-change-storage-risk.md) — Estimates storage requirements for CockroachDB online schema change backfills using SHOW RANGES WITH DETAILS, KEYS, INDEXES. Use before CREATE INDEX, ADD... _(+1 supporting files)_
- [`references/auditing-table-statistics.md`](references/auditing-table-statistics.md) — Audits optimizer table statistics for staleness, missing coverage, and data quality issues using SHOW STATISTICS. Use when diagnosing poor query... _(+2 supporting files)_
- [`references/monitoring-background-jobs.md`](references/monitoring-background-jobs.md) — Monitors CockroachDB background job health by identifying failed, paused, and long-running jobs using SHOW JOBS and SHOW AUTOMATIC JOBS. Surfaces schema... _(+4 supporting files)_
- [`references/profiling-statement-fingerprints.md`](references/profiling-statement-fingerprints.md) — Ranks and analyzes statement fingerprints using aggregated SQL statistics from crdb_internal.statement_statistics to identify slow, resource-intensive, or... _(+3 supporting files)_
- [`references/profiling-transaction-fingerprints.md`](references/profiling-transaction-fingerprints.md) — Analyzes transaction fingerprints using aggregated statistics from crdb_internal.transaction_statistics to identify high-retry transactions, contention... _(+3 supporting files)_
- [`references/triaging-live-sql-activity.md`](references/triaging-live-sql-activity.md) — Diagnoses live CockroachDB cluster performance issues by identifying long-running queries, busy sessions, and active transactions using SQL-only interfaces.... _(+2 supporting files)_
