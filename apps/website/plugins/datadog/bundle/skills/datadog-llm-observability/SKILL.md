---
name: datadog-llm-observability
description: 'Instrument AI/LLM apps with Datadog LLM Observability, diagnose production LLM trace failures, build evaluation pipelines, and analyze agent experiments.'
license: MIT
source: https://github.com/datadog-labs/agent-skills
---

# Datadog LLM & Agent Observability

Provides Datadog LLM & Agent Observability workflows covering SDK instrumentation, root-cause analysis on production LLM traces, trace replay, online/offline evaluation pipelines, and experiment analysis.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/instrument-llmo.md`](references/instrument-llmo.md) — Instrument the current project with Datadog LLM Observability for Python or Node.js/Next.js backends that call LLMs or run AI agents. Detects the runtime... _(+4 supporting files)_
- [`references/trace-rca.md`](references/trace-rca.md) — Root cause analysis on production LLM traces. Diagnoses why an LLM application is failing — works from eval judge verdicts, runtime errors, or structural...
- [`references/eval-bootstrap.md`](references/eval-bootstrap.md) — Bootstrap evaluators from production traces — by default propose online LLM-judge evaluators and, after you confirm, create them in Datadog as disabled...
- [`references/eval-pipeline.md`](references/eval-pipeline.md) — End-to-end Agent Observability pipeline for an instrumented ml_app: classify production traces, root-cause failures, bootstrap evaluators, and optionally... _(+2 supporting files)_
- [`references/experiment-bootstrap.md`](references/experiment-bootstrap.md) — Bootstrap a reproducible LLM Observability experiment through the Python ddtrace SDK or the Node dd-trace SDK. Use for experiment, dataset, evaluator,... _(+13 supporting files)_
- [`references/experiment-analyzer.md`](references/experiment-analyzer.md) — Analyze LLM experiment results. Handles single or comparative experiments, exploratory or Q&A modes. Use when user says "analyze experiment", "compare...
- [`references/replay-trace.md`](references/replay-trace.md) — Iterate on ONE Agent Observability / LLM Obs trace by re-running it against LOCAL code, diffing old and new output, and looping (change code → replay →... _(+3 supporting files)_
- [`references/session-classify.md`](references/session-classify.md) — Classify whether user intent was satisfied in a Datadog Agent Observability trace or session. Three modes: (1) session_id — classify a single CMD+I...
- [`references/anthropic-usage-onboarding.md`](references/anthropic-usage-onboarding.md) — Connects Anthropic to Datadog so the user can see Claude usage and cost data — organization-wide usage on the Platform plan, per-user usage on the... _(+2 supporting files)_
- [`references/openai-onboarding.md`](references/openai-onboarding.md) — Connects OpenAI to Datadog so the user can see organization-wide OpenAI API usage metrics and OpenAI costs in Cloud Cost Management (on by default). Guides... _(+2 supporting files)_
