---
name: elastic-observability
description: 'Run SRE incident triage, service reliability analysis, Kubernetes and cloud-security posture investigations, LLM observability, and telemetry onboarding in Elastic.'
license: Apache-2.0
source: https://github.com/elastic/agent-skills
---

# Elastic Observability & SRE Triage

Guides Elastic Observability workflows for SRE triage, service reliability, Kubernetes investigations, CSP analysis, LLM observability, and telemetry onboarding.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/csp-investigation.md`](references/csp-investigation.md) — Investigate cloud-provider (CSP) service issues — AWS today (the reasoning applies to any AWS service; schema and failure signatures are deepest for RDS,... _(+1 supporting files)_
- [`references/k8s-investigation.md`](references/k8s-investigation.md) — Investigate Kubernetes workload, node, and control-plane issues using OTel telemetry (EDOT). Use when diagnosing pod failures (CrashLoopBackOff, OOMKilled,... _(+2 supporting files)_
- [`references/llm-obs.md`](references/llm-obs.md) — Answer questions about LLM and agentic-application behavior from data already ingested into Elastic: latency and error rate, token and cost utilization,... _(+3 supporting files)_
- [`references/onboarding.md`](references/onboarding.md) — Onboard an application into Elastic Observability with the Elastic Distribution of OpenTelemetry (EDOT): route on language and runtime, detect and replace a... _(+4 supporting files)_
- [`references/service-reliability.md`](references/service-reliability.md) — Design and operate service reliability targets in Elastic Observability: choose an SLI type and a defensible target, pick a time window and budgeting... _(+3 supporting files)_
- [`references/sre-triage.md`](references/sre-triage.md) — Triage a degraded or suspect service end to end: read SLO status and burn rate, check active alerting rules and ML anomalies, measure throughput, latency,... _(+3 supporting files)_
