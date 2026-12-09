---
name: grafana-k6-testing
description: 'Author, validate, and investigate Grafana k6 load, stress, soak, and browser tests, analyze performance trends, and manage Grafana Cloud k6.'
license: Apache-2.0
source: https://github.com/grafana/skills
---

# Grafana k6 Performance & Load Testing

Provides official Grafana k6 load testing, browser testing, website performance testing, trend analysis, maintenance, and Grafana Cloud k6 test investigation playbooks.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/k6-core.md`](references/k6-core.md) — Generate, validate, and review k6 test scripts — load, stress, spike, soak, smoke, breakpoint, functional, and protocol. Covers HTTP, WebSocket, gRPC,... _(+18 supporting files)_
- [`references/k6-browser-test.md`](references/k6-browser-test.md) — Generate a working k6 browser test (k6/browser) from a plain-language description of a user journey — no CSS selectors or technical detail needed. Explores... _(+5 supporting files)_
- [`references/k6-perf-test-website.md`](references/k6-perf-test-website.md) — Use when the user wants to performance-test, load-test, or stress-test a public website end-to-end with k6. Produces a hybrid (protocol + browser) test... _(+11 supporting files)_
- [`references/k6-cloud-investigate-test.md`](references/k6-cloud-investigate-test.md) — Investigate a Grafana Cloud k6 test — describe the script, list run history, identify pass/fail status, pull raw metric time-series and log lines for one or... _(+1 supporting files)_
- [`references/k6-trend-analysis.md`](references/k6-trend-analysis.md) — Analyze Grafana Cloud k6 test run trends over time. Detects slow metric drift (e.g., P95 latency creeping up while still passing thresholds), computes...
- [`references/k6-test-maintenance.md`](references/k6-test-maintenance.md) — Maintain and improve existing k6 test scripts. Covers threshold tightening based on trend data, version migration between k6 releases, auto-fixing tests... _(+2 supporting files)_
- [`references/k6-manage.md`](references/k6-manage.md) — Interact with Grafana Cloud k6 (GCk6) — manage load tests, test runs, scripts, projects, schedules, env vars, fetch metrics or logs, and run scripts locally... _(+1 supporting files)_
