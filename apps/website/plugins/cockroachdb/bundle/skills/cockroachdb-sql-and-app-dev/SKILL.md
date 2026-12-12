---
name: cockroachdb-sql-and-app-dev
description: 'Design hotspot-free CockroachDB schemas with UUID keys, write optimal distributed SQL, implement SQLSTATE 40001 transaction retries, and build multi-region apps.'
license: Apache-2.0
source: https://github.com/cockroachdb/claude-plugin
---

# CockroachDB SQL, Schema & Application Development

Covers CockroachDB distributed SQL authoring, schema design, transaction patterns and benchmarking, and multi-region application architecture.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/cockroachdb-sql.md`](references/cockroachdb-sql.md) — Use when writing, generating, or optimizing SQL for CockroachDB, designing CockroachDB schemas, or when the user asks about CockroachDB-specific SQL... _(+7 supporting files)_
- [`references/benchmarking-transaction-patterns.md`](references/benchmarking-transaction-patterns.md) — Guides benchmarking and comparing explicit multi-statement transactions versus single-statement CTE transactions in CockroachDB, with fair test methodology,...
- [`references/designing-application-transactions.md`](references/designing-application-transactions.md) — Guides application developers in designing correct and performant transaction patterns for CockroachDB, covering transaction lifetime, implicit vs explicit... _(+1 supporting files)_
- [`references/designing-multi-region-applications.md`](references/designing-multi-region-applications.md) — Guides developers in selecting and implementing multi-region patterns for CockroachDB applications, covering active-passive vs active-active architectures,...
