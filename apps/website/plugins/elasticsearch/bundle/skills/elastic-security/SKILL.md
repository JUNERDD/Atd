---
name: elastic-security
description: 'Triage and analyze Elastic Security alerts, conduct threat hunting, manage detection rules and security cases, and configure security ML integrations.'
license: Apache-2.0
source: https://github.com/elastic/agent-skills
---

# Elastic Security SIEM & Threat Hunting

Equips Elastic Security analysts with workflows for SIEM alert triage and analysis, threat hunting, detection rule management, case management, and ML integrations.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/alert-analysis.md`](references/alert-analysis.md) — Investigate a specific Elastic Security detection alert: gather context, assess entity risk, classify the threat, document findings, and optionally... _(+1 supporting files)_
- [`references/alert-triage.md`](references/alert-triage.md) — Prioritize and rank the Elastic Security alert queue by weighted risk — base risk score, MITRE tactic boost, entity risk, and asset criticality — then...
- [`references/case-management.md`](references/case-management.md) — Create, search, update, and manage SOC cases via the Kibana Cases API. Use when tracking incidents, linking alerts to cases, adding investigation notes, or... _(+3 supporting files)_
- [`references/detection-rule-management.md`](references/detection-rule-management.md) — Create, tune, and manage Elastic Security detection rules (SIEM and Endpoint). Use for false positives, exceptions, new coverage, noisy rules, or rule... _(+10 supporting files)_
- [`references/generate-security-sample-data.md`](references/generate-security-sample-data.md) — Generate sample security events, attack scenarios, and synthetic alerts for Elastic Security. Use when demoing, populating dashboards, testing detection... _(+5 supporting files)_
- [`references/ml-integrations.md`](references/ml-integrations.md) — Install and manage Elastic security ML integration packages (beaconing, ded, dga, lmd, pad, problemchild, security_ai). Handles the full lifecycle:... _(+2 supporting files)_
- [`references/threat-hunting.md`](references/threat-hunting.md) — Hypothesis-driven threat hunting in Elastic Security using iterative ES|QL exploration. Covers IOC search, anomaly identification, baseline comparison,... _(+2 supporting files)_
