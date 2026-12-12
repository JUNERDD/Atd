---
name: launchdarkly-observability
description: 'Investigate LaunchDarkly alerts and production incidents from logs, traces, errors, and sessions, build observability graphs, and prepare fix PRs.'
license: Apache-2.0
source: https://github.com/launchdarkly/ai-tooling
---

# LaunchDarkly Observability & Triage

Guides root-cause investigation using LaunchDarkly observability data (logs, traces, errors, sessions, metrics), firing alert triage, graph creation, and SDK observability setup.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/investigate.md`](references/investigate.md) — Finds the root cause of a production problem from observability data (logs, traces, errors, sessions, metrics): scope and onset, what changed (deploys and...
- [`references/alert-investigation.md`](references/alert-investigation.md) — Investigates a firing or recently fired observability alert: finds the firing and replays the value it evaluated, decides whether the alert is chronic noise...
- [`references/create-graph.md`](references/create-graph.md) — Creates observability dashboards and graphs from logs, traces, errors, sessions, metrics, and events data by previewing charts inline and saving them to a...
- [`references/create-fix-pr.md`](references/create-fix-pr.md) — Investigates a root cause and files a minimal fix PR for a reported bug or observability finding.
- [`references/observability-plugin-setup.md`](references/observability-plugin-setup.md) — Set up LaunchDarkly observability for an app that already uses a LaunchDarkly SDK by adding the observability plugin to its existing client and opening a... _(+1 supporting files)_
