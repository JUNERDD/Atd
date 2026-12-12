---
name: grafana-cloud-ops
description: 'Operate Grafana Cloud observability, debug Prometheus cardinality and Loki labels, cut metrics cost with Adaptive Metrics, and manage IRM/OnCall.'
license: Apache-2.0
source: https://github.com/grafana/skills
---

# Grafana Cloud Observability & Cost Control

Covers Grafana Cloud administration, App/Database/Infrastructure Observability, frontend session RCA, Prometheus cardinality & label strategy, Loki label analysis, Adaptive Metrics cost reduction, and OnCall/IRM.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/app-observability.md`](references/app-observability.md) — Get RED metrics + service maps + frontend RUM + AI/LLM monitoring out of Grafana Cloud — Application Observability (`traces_spanmetrics_*` from OTel traces,... _(+5 supporting files)_
- [`references/database-observability.md`](references/database-observability.md) — Set up Grafana Cloud Database Observability for MySQL and PostgreSQL — enables `pg_stat_statements` / Performance Schema, creates a least-privilege... _(+2 supporting files)_
- [`references/infrastructure.md`](references/infrastructure.md) — Ship Kubernetes, host, container, and cloud-provider telemetry into Grafana Cloud — `k8s-monitoring` Helm chart for K8s clusters (metrics + logs + traces +... _(+2 supporting files)_
- [`references/frontend-session-rca.md`](references/frontend-session-rca.md) — Diagnoses a Grafana Frontend Observability (RUM) session: whether it is healthy, what went wrong, ranked problems with timestamps and evidence, likely... _(+3 supporting files)_
- [`references/prometheus-cardinality-troubleshooter.md`](references/prometheus-cardinality-troubleshooter.md) — Diagnostic guide for active Prometheus cardinality problems — slow queries, OOMing Prometheus, high Grafana Cloud Active Series or DPM bills, "too many...
- [`references/prometheus-label-strategy.md`](references/prometheus-label-strategy.md) — Expert evaluator for Prometheus label strategy on Grafana Cloud. Audits, designs, and improves label schemas using cardinality scoring, access-pattern...
- [`references/loki-label-analyzer.md`](references/loki-label-analyzer.md) — Expert evaluator for Grafana Loki label strategy. Audits, designs, and improves label schemas using cardinality scoring, access-pattern alignment, static... _(+4 supporting files)_
- [`references/adaptive-metrics.md`](references/adaptive-metrics.md) — Cut Grafana Cloud Metrics cost by shrinking active-series count with Adaptive Metrics aggregation rules — auto-recommendations from query history, custom... _(+1 supporting files)_
- [`references/cost-management.md`](references/cost-management.md) — Cut your Grafana Cloud bill by attributing spend to teams and reducing telemetry volume. Covers FOCUS-compliant billing dashboards, cost-attribution labels... _(+2 supporting files)_
- [`references/dpm-finder.md`](references/dpm-finder.md) — Find the Prometheus metrics that drive your Grafana Cloud bill. `dpm-finder` is a Grafana Professional Services CLI that ranks metrics by Data Points per... _(+1 supporting files)_
- [`references/oncall-irm.md`](references/oncall-irm.md) — Route alerts, run on-call rotations, and drive incidents in Grafana IRM / OnCall — integrations (Alertmanager / Grafana Alerting / generic webhook /... _(+2 supporting files)_
- [`references/synthetic-monitoring-checks.md`](references/synthetic-monitoring-checks.md) — Author Grafana Cloud Synthetic Monitoring checks, with deep coverage of k6 scripted and browser checks: SM's single-VU/single-iteration execution model,... _(+1 supporting files)_
- [`references/admin.md`](references/admin.md) — Manage Grafana Cloud accounts — organizations, stacks, RBAC roles and assignments, SSO/SAML/OAuth/GitHub auth, service accounts for CI/CD, user invites,... _(+3 supporting files)_
- [`references/private-connectivity.md`](references/private-connectivity.md) — Set up private network connectivity to Grafana Cloud — AWS PrivateLink, Azure Private Link, GCP Private Service Connect, and Private Data Source Connect... _(+2 supporting files)_
