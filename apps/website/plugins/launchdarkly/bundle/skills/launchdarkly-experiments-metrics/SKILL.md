---
name: launchdarkly-experiments-metrics
description: 'Design experiment hypotheses, configure and orchestrate LaunchDarkly experiments, and select, create, and instrument decision metrics.'
license: Apache-2.0
source: https://github.com/launchdarkly/ai-tooling
---

# LaunchDarkly Experiments & Metrics

Provides end-to-end LaunchDarkly experimentation and metric workflows: hypothesis grading, experiment setup and orchestration, metric selection/creation, and SDK track() instrumentation.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/experiment-guide.md`](references/experiment-guide.md) — Guide a developer from 'I don't know what to test' to a ready-to-create LaunchDarkly experiment. Use when someone wants to run an experiment or A/B test but... _(+3 supporting files)_
- [`references/experiment-hypothesis-builder.md`](references/experiment-hypothesis-builder.md) — Help a user turn a rough idea into a strong, testable experiment hypothesis, or grade one they already wrote. Scores the draft against the Change /...
- [`references/experiment-setup.md`](references/experiment-setup.md) — Set up and run experiments in LaunchDarkly. Create experiments with metrics, treatments, and flag config, start iterations to collect data, swap design...
- [`references/experiment-orchestration.md`](references/experiment-orchestration.md) — Takes a product goal through a LaunchDarkly experiment and, if it wins, a guarded rollout (or a regular rollout on plans without guarded rollouts). Uses...
- [`references/metric-choose.md`](references/metric-choose.md) — Choose the right metrics for a LaunchDarkly experiment, guarded rollout, or environment release plan. Use when the user wants to know which metrics to use,...
- [`references/metric-create.md`](references/metric-create.md) — Create a LaunchDarkly metric that measures what matters for an experiment or rollout. Use when the user wants to create a metric, track an event, measure...
- [`references/metric-instrument.md`](references/metric-instrument.md) — Instrument a LaunchDarkly metric event in a codebase by adding a track() call. Use when the user wants to wire up an event, instrument an action for a... _(+1 supporting files)_
