---
name: datadog-logs-monitors
description: 'Search and optimize Datadog logs, manage pipelines and archives, configure monitors and alerts, investigate CI/PR failures, and look up Datadog docs.'
license: MIT AND Apache-2.0
source: https://github.com/datadog-labs/agent-skills
---

# Datadog Logs, Monitors & Docs

Covers Datadog log search, log pipelines/cost control, monitor alerting best practices, flaky test & CI triage, IDP software catalog queries, and official documentation lookup.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/dd-logs.md`](references/dd-logs.md) — Datadog Log Management. Search and analyze logs in Datadog, configure archives, log-based metrics, and exclusion filters, and control indexing and ingestion...
- [`references/dd-monitors.md`](references/dd-monitors.md) — Datadog monitors and alerting. List and search monitors, create or update them from files, tune thresholds and notifications, and apply alerting best...
- [`references/dd-docs.md`](references/dd-docs.md) — Look up Datadog documentation, limits, and feature availability. Prefer search_datadog_documentation when that MCP tool is available, then one Markdown page...
- [`references/dd-pup-cli.md`](references/dd-pup-cli.md) — Datadog CLI (pup) for Datadog app URLs and API operations, including notebooks, dashboards, metrics, logs, monitors, traces, SLOs, incidents, and audit...
- [`references/pup-logs.md`](references/pup-logs.md) — Log management - search, pipelines, archives, and cost control.
- [`references/pup-monitors.md`](references/pup-monitors.md) — Monitor management - create, update, mute, and alerting best practices.
- [`references/pup-idp.md`](references/pup-idp.md) — Find, filter, count, and connect software, teams, engineering work and delivery, infrastructure, and operational or security records through Pup's read-only... _(+3 supporting files)_
- [`references/pup-triage-flaky-test.md`](references/pup-triage-flaky-test.md) — Load when investigating a specific flaky test. Gets history, failure pattern, and category, then recommends fix, quarantine, or escalate. _(+1 supporting files)_
- [`references/pup-unblock-pr.md`](references/pup-unblock-pr.md) — Load when investigating a failing PR CI pipeline or checking PR health. Attributes each CI failure as flaky, infra, or regression, proposes a targeted... _(+1 supporting files)_
