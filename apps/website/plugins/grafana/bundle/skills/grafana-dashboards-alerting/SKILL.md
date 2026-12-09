---
name: grafana-dashboards-alerting
description: 'Build and ship Grafana dashboards as JSON, configure Alerting, IRM, and SLOs, provision data sources in YAML/Terraform, and manage Grafana OSS.'
license: Apache-2.0
source: https://github.com/grafana/skills
---

# Grafana Dashboards, Alerting & Provisioning

Provides authoritative workflows for building Grafana dashboards via JSON/HTTP API, configuring Alerting/IRM/SLOs, provisioning data sources, and operating Grafana OSS and Scenes plugins.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/dashboarding.md`](references/dashboarding.md) — Build, modify, and ship Grafana dashboards as JSON via the HTTP API — panel types (timeseries / stat / gauge / table / heatmap / logs / traces /... _(+1 supporting files)_
- [`references/alerting-irm.md`](references/alerting-irm.md) — Configure Grafana Alerting, Incident Response Management (IRM), and SLOs end-to-end — provisions Grafana-managed and data-source-managed alert rules,... _(+3 supporting files)_
- [`references/grafana-oss.md`](references/grafana-oss.md) — Configure Grafana OSS — provisions dashboards from YAML, sets up data sources (Prometheus / Loki / Tempo / Pyroscope), writes dashboard JSON with template... _(+8 supporting files)_
- [`references/datasources-provisioning.md`](references/datasources-provisioning.md) — Generate a copy-paste Grafana data source provisioning file (YAML or Terraform) for any plugin from its standardized settings schema on the plugins CDN. Use...
- [`references/grafana-scenes.md`](references/grafana-scenes.md) — Build Grafana plugin pages using the @grafana/scenes framework. Use when creating new scene pages, adding panels/visualizations, setting up drilldown...
- [`references/app-sdk-concepts.md`](references/app-sdk-concepts.md) — Use when starting any grafana-app-sdk work — scaffolding a Grafana app, initializing a Grafana App Platform app, picking a deployment mode (standalone... _(+6 supporting files)_
