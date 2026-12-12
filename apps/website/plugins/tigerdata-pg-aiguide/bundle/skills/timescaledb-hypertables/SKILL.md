---
name: timescaledb-hypertables
description: 'Configure TimescaleDB hypertables, compression, and continuous aggregates, find hypertable candidates, migrate existing tables, and use time-series hyperfunctions.'
license: Apache-2.0
source: https://github.com/timescale/pg-aiguide
---

# TimescaleDB Hypertables & Hyperfunctions

Provides authoritative TimescaleDB playbooks for hypertable setup, candidate discovery, migrating standard Postgres tables to hypertables, and analytical hyperfunctions.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/setup-timescaledb-hypertables.md`](references/setup-timescaledb-hypertables.md) — Use this skill when creating database schemas or tables for Timescale, TimescaleDB, TigerData, or Tiger Cloud, especially for time-series, IoT, metrics,...
- [`references/find-hypertable-candidates.md`](references/find-hypertable-candidates.md) — Use this skill to analyze an existing PostgreSQL database and identify which tables should be converted to Timescale/TimescaleDB hypertables. **Trigger when...
- [`references/migrate-postgres-tables-to-hypertables.md`](references/migrate-postgres-tables-to-hypertables.md) — Use this skill to migrate identified PostgreSQL tables to Timescale/TimescaleDB hypertables with optimal configuration and validation. **Trigger when user...
- [`references/timescaledb-hyperfunctions.md`](references/timescaledb-hyperfunctions.md) — Use this skill when writing analytical SQL over time-series data with the TimescaleDB Toolkit (timescaledb_toolkit extension) hyperfunctions: approximate...
