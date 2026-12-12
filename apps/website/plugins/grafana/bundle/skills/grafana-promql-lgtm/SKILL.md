---
name: grafana-promql-lgtm
description: 'Write and optimize PromQL and LogQL queries and operate the Grafana LGTM stack (Prometheus, Loki, Tempo, Mimir, Pyroscope) for performance RCA.'
license: Apache-2.0
source: https://github.com/grafana/skills
---

# Grafana PromQL & LGTM Stack

Covers PromQL query authoring and optimization alongside the full Grafana LGTM telemetry stack (Prometheus, Loki, Tempo, Mimir, Pyroscope, profilecli, and performance RCA).

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/promql.md`](references/promql.md) — Write, validate, and optimize PromQL for Prometheus / Grafana Mimir / Grafana Cloud Metrics. Covers `rate` vs `irate` vs `increase`, label matchers and... _(+1 supporting files)_
- [`references/prometheus.md`](references/prometheus.md) — Prometheus and Grafana Cloud Metrics overview including PromQL query language, Metrics Drilldown, alerting, recording rules, and integration patterns. Use...
- [`references/loki.md`](references/loki.md) — Grafana Loki log aggregation and LogQL query language. Covers LogQL syntax (log queries, metric queries, label matchers, line filters, parsers:...
- [`references/tempo.md`](references/tempo.md) — Stand up Grafana Tempo as a cost-efficient distributed-tracing backend that only needs object storage, and write TraceQL queries against it. Covers OTLP +... _(+2 supporting files)_
- [`references/mimir.md`](references/mimir.md) — Stand up Grafana Mimir for horizontally scalable, multi-tenant, long-term Prometheus + OTLP metrics storage. Covers monolithic / read-write / microservices... _(+2 supporting files)_
- [`references/pyroscope.md`](references/pyroscope.md) — Continuously profile applications with Grafana Pyroscope and read the result as flame graphs. Covers three instrumentation paths — language SDK push (Go /... _(+2 supporting files)_
- [`references/profilecli-insights.md`](references/profilecli-insights.md) — Query live Pyroscope profiles with profilecli, analyze them with pprof, and correlate hot functions with checked-out source code. Use when the user asks to...
- [`references/performance-rca.md`](references/performance-rca.md) — Investigates CPU, memory, and contention problems with Grafana Pyroscope profiles via the gcx CLI. Compares affected and baseline workloads, locates changed... _(+1 supporting files)_
