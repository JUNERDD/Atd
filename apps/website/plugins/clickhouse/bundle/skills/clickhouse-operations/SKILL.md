---
name: clickhouse-operations
description: 'Operate ClickHouse Cloud infrastructure, ClickStack OpenTelemetry Collector pipelines, and Managed Postgres RCA.'
---

Last updated 2026-11-24 for clickhousectl 0.6.1. (update the CLI with `clickhousectl update`, update skills with `clickhousectl skills`)

# ClickHouse with clickhousectl

`clickhousectl` manages ClickHouse in two environments:

- **Local** — ClickHouse installed and running on the user's machine, for development.
- **Cloud** — managed ClickHouse Cloud services, for production: fully managed, automatic scaling, backups, and upgrades.

This file routes to the right reference. The step-by-step workflows live in `references/infra-ch-local.md` and `references/infra-ch-cloud.md` — read the one that matches the user's situation before running commands.

## Which reference to use

| The user wants to...                                                                | Read                                                                                                                                                                            |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build an app with ClickHouse, develop or prototype locally, no cloud account needed | [references/infra-ch-local.md](references/infra-ch-local.md)                                                                                                                    |
| Go to production, host a managed ClickHouse, or use ClickHouse Cloud explicitly     | [references/infra-ch-cloud.md](references/infra-ch-cloud.md)                                                                                                                    |
| Operate an existing cloud service (schemas, users, queries against it)              | [references/infra-ch-cloud.md](references/infra-ch-cloud.md)                                                                                                                    |
| Develop locally now, ship to production later                                       | Start with [references/infra-ch-local.md](references/infra-ch-local.md); it points to [references/infra-ch-cloud.md](references/infra-ch-cloud.md) when it's time to go to prod |

If it's genuinely ambiguous (e.g. "set up ClickHouse for my app"), default to local for development tasks and ask before creating anything in the cloud — cloud services cost money.

## Prerequisites (both workflows)

Check that `clickhousectl` is installed:

```bash
which clickhousectl
```

If not found, install it:

```bash
curl -fsSL https://clickhouse.com/cli | sh
```

This installs to `~/.local/bin/clickhousectl` (with a `chctl` alias). If the command is still not found, suggest `export PATH="$HOME/.local/bin:$PATH"` or a new terminal.

All commands accept `--json` for machine-readable output, and switch to JSON automatically when run by a coding agent. SQL output from `local client` and `local postgres client` stays in psql or clickhouse-client's native format. Exit codes: 0 success, 1 error, 2 usage error, 3 cancelled, 4 auth required.

To find a command or flag by keyword, run `clickhousectl search <words>`. To check state before acting, run `clickhousectl local status` (this project's local ClickHouse and Postgres instances), `clickhousectl cloud auth status` (the active Cloud credentials) and `clickhousectl cloud use` (the organization pinned for this project, if any).

If the CLI lacked something you needed, or its help misled you, send a short note to the clickhousectl team with `clickhousectl feedback "<the gap>"`.

## Related

- When designing schemas, consult the `clickhouse-best-practices` skill for ORDER BY selection, data types, and partitioning.
- For Postgres (local development or managed ClickHouse Cloud Postgres), use the `infra-postgres` skill.

## Bundled References

Read the matching reference file on demand for detailed upstream guidance:

- [`references/infra-clickhouse.md`](references/infra-clickhouse.md) — ClickHouse Cloud infrastructure provisioning and cluster management
- [`references/infra-ch-cloud.md`](references/infra-ch-cloud.md) — ClickHouse infra reference: infra-ch-cloud
- [`references/infra-ch-local.md`](references/infra-ch-local.md) — ClickHouse infra reference: infra-ch-local
- [`references/clickstack-otel-collector.md`](references/clickstack-otel-collector.md) — ClickStack OpenTelemetry Collector configuration for logs, traces, and metrics
- [`references/managed-postgres-rca.md`](references/managed-postgres-rca.md) — ClickHouse Managed Postgres root-cause analysis methodology
- [`references/pg-rca-heuristic-full-scan.md`](references/pg-rca-heuristic-full-scan.md) — Managed Postgres RCA rule: pg-rca-heuristic-full-scan
- [`references/pg-rca-heuristic-hot-loop.md`](references/pg-rca-heuristic-hot-loop.md) — Managed Postgres RCA rule: pg-rca-heuristic-hot-loop
- [`references/pg-rca-heuristic-write-congestion.md`](references/pg-rca-heuristic-write-congestion.md) — Managed Postgres RCA rule: pg-rca-heuristic-write-congestion
- [`references/pg-rca-openapi-discovery.md`](references/pg-rca-openapi-discovery.md) — Managed Postgres RCA rule: pg-rca-openapi-discovery
- [`references/pg-rca-output-template.md`](references/pg-rca-output-template.md) — Managed Postgres RCA rule: pg-rca-output-template
- [`references/pg-rca-prometheus-scrape.md`](references/pg-rca-prometheus-scrape.md) — Managed Postgres RCA rule: pg-rca-prometheus-scrape
- [`references/pg-rca-recommend-only.md`](references/pg-rca-recommend-only.md) — Managed Postgres RCA rule: pg-rca-recommend-only
- [`references/pg-rca-slow-query-patterns-fields.md`](references/pg-rca-slow-query-patterns-fields.md) — Managed Postgres RCA rule: pg-rca-slow-query-patterns-fields
- [`references/pg-rca-triage.md`](references/pg-rca-triage.md) — Managed Postgres RCA rule: pg-rca-triage
- [`references/infra-postgres.md`](references/infra-postgres.md) — ClickHouse Managed Postgres infrastructure setup and operations

---

_Adapted from ClickHouse/agent-skills (Apache-2.0 License)._
