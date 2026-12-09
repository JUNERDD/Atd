---
name: cockroachdb-migrations-molt
description: 'Migrate databases from PostgreSQL, MySQL, Oracle, or MSSQL to CockroachDB using MOLT Fetch, Replicator, and Verify, and spin up local clusters.'
license: Apache-2.0
source: https://github.com/cockroachdb/claude-plugin
---

# CockroachDB Migrations (MOLT) & Local Clusters

Guides setting up local development clusters and executing online data migrations and verification with CockroachDB MOLT tools.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/molt-fetch.md`](references/molt-fetch.md) — Guide for using molt fetch to migrate data from PostgreSQL, MySQL, Oracle, or MSSQL to CockroachDB. Use when running molt fetch commands, configuring... _(+1 supporting files)_
- [`references/molt-replicator.md`](references/molt-replicator.md) — Guide for using the CockroachDB replicator to continuously replicate changes from PostgreSQL, MySQL, or Oracle to CockroachDB after an initial molt fetch... _(+1 supporting files)_
- [`references/molt-verify.md`](references/molt-verify.md) — Guide for using molt verify to compare source and target databases for schema and row-level consistency after a migration. Use when running verify commands,... _(+1 supporting files)_
- [`references/setting-up-local-cluster.md`](references/setting-up-local-cluster.md) — Downloads and starts a local CockroachDB cluster for development using the official binary. Use when a developer needs a local CockroachDB instance, when no...
