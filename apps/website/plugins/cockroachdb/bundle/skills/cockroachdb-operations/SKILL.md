---
name: cockroachdb-operations
description: 'Review CockroachDB cluster health, provision production clusters, manage capacity and settings, run maintenance, upgrade versions, and manage TLS/encryption.'
license: Apache-2.0
source: https://github.com/cockroachdb/claude-plugin
---

# CockroachDB Operations & Cluster Lifecycle

Covers Day-1 and Day-2 CockroachDB cluster operations across CockroachDB Cloud and self-hosted clusters.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/managing-certificates-and-encryption.md`](references/managing-certificates-and-encryption.md) — Manages TLS certificate and encryption key lifecycle across all tiers. Self-Hosted covers certificate expiry monitoring, node/CA/client cert rotation, and... _(+4 supporting files)_
- [`references/managing-cluster-capacity.md`](references/managing-cluster-capacity.md) — Manages CockroachDB cluster capacity across all tiers. Self-Hosted covers node decommissioning for permanent removal and adding nodes for expansion.... _(+2 supporting files)_
- [`references/managing-cluster-settings.md`](references/managing-cluster-settings.md) — Reviews, audits, and modifies CockroachDB cluster settings. Self-Hosted has full control over all settings and start flags. Advanced/BYOC can modify most... _(+5 supporting files)_
- [`references/performing-cluster-maintenance.md`](references/performing-cluster-maintenance.md) — Manages planned cluster maintenance across all tiers. Self-Hosted covers node drain procedures for OS patching, hardware changes, and configuration updates.... _(+3 supporting files)_
- [`references/provisioning-cluster-for-production.md`](references/provisioning-cluster-for-production.md) — Guides initial CockroachDB cluster provisioning and production deployment. Self-Hosted covers cockroach start/init, Kubernetes deployment (Operator, Helm),... _(+2 supporting files)_
- [`references/reviewing-cluster-health.md`](references/reviewing-cluster-health.md) — Performs a comprehensive health check of a CockroachDB cluster. Gathers deployment context first, then provides tier-appropriate diagnostics. Self-Hosted... _(+1 supporting files)_
- [`references/upgrading-cluster-version.md`](references/upgrading-cluster-version.md) — Guides CockroachDB version upgrades with tier-appropriate procedures. Self-Hosted covers manual rolling binary replacement with finalization control....
