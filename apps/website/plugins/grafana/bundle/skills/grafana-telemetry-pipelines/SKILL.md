---
name: grafana-telemetry-pipelines
description: 'Instrument apps with OpenTelemetry, build unified Grafana Alloy telemetry pipelines, and deploy Grafana Beyla eBPF auto-instrumentation.'
license: Apache-2.0
source: https://github.com/grafana/skills
---

# Grafana OpenTelemetry, Alloy & Beyla

Guides end-to-end telemetry collection into Grafana using OpenTelemetry SDKs, Grafana Alloy collector pipelines, Fleet Management, and Beyla eBPF auto-instrumentation.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/opentelemetry.md`](references/opentelemetry.md) — Instrument any app with OpenTelemetry and ship metrics / logs / traces to Grafana Cloud or self-hosted Mimir / Loki / Tempo / Pyroscope. Covers SDK... _(+2 supporting files)_
- [`references/alloy.md`](references/alloy.md) — Build a unified telemetry pipeline with Grafana Alloy — one OpenTelemetry-compatible binary that collects metrics, logs, traces, and profiles and ships to... _(+3 supporting files)_
- [`references/beyla.md`](references/beyla.md) — Auto-instrument an application's HTTP / gRPC / DB traffic with Grafana Beyla eBPF — no code changes, no SDK, no restart. Covers requirements (Linux 5.8+... _(+2 supporting files)_
- [`references/fleet-management.md`](references/fleet-management.md) — Manage a fleet of Grafana Alloy collectors with Fleet Management — author Alloy pipelines once, target them via attribute matchers (`env="production"`,... _(+2 supporting files)_
- [`references/send-data.md`](references/send-data.md) — Sending telemetry data to Grafana Cloud — metrics via Prometheus remote write or OTLP, logs via Loki push or Alloy, traces via OTLP to Tempo, profiles via...
