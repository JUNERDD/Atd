---
name: datadog-audit-security
description: 'Run Datadog Audit Trail investigations, key-compromise forensics, SOC 2/PCI compliance reports, cost spike root-cause analysis, and security posture checks.'
license: MIT
source: https://github.com/datadog-labs/agent-skills
---

# Datadog Audit Trail, Security & Cost

Equips the agent with Datadog Audit Trail forensic workflows (who changed what, API key compromise, AI/MCP activity audits, SOC 2/PCI compliance), security instrumentation, and cost-optimization analysis.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/audit-overview.md`](references/audit-overview.md) — Audit Trail investigations - who changed what, key compromise, cost spike root cause, compliance evidence (SOC 2/PCI), and AI activity auditing.
- [`references/audit-security-investigation.md`](references/audit-security-investigation.md) — Answer "who did what" security questions from Audit Trail — deletions, config changes, login activity, permission changes, actions from a specific user or IP.
- [`references/audit-key-compromise.md`](references/audit-key-compromise.md) — Investigate a potentially compromised Datadog API key — timeline of actions, geo/IP breakdown, endpoints called, anomaly flags, and remediation steps.
- [`references/audit-cost-spike-investigation.md`](references/audit-cost-spike-investigation.md) — Investigate a Datadog product usage or cost spike by correlating Usage Metering data (when/what spiked) with Audit Trail config changes (who changed what in...
- [`references/audit-compliance-report.md`](references/audit-compliance-report.md) — Generate auditor-ready compliance evidence from Datadog Audit Trail for SOC 2 and PCI DSS. Maps framework controls to specific query patterns and produces... _(+1 supporting files)_
- [`references/audit-ai-activity.md`](references/audit-ai-activity.md) — Audit Datadog MCP calls and changes made through MCP, plus Datadog AI agent activity, from Audit Trail. MCP calls and Bits SRE investigations are different...
- [`references/instrument-aap.md`](references/instrument-aap.md) — Sets up Datadog App and API Protection (AAP, also called AppSec or ASM) in a service's Datadog tracer (Python, Node.js, Java, Go, Ruby, .NET, PHP) or at an... _(+13 supporting files)_
- [`references/optimization-recommendations.md`](references/optimization-recommendations.md) — Gives a short preview of the optimizations Datadog already finds for the user's org, in two sections, with links to the Datadog pages that hold the full... _(+1 supporting files)_
- [`references/aws-cloud-cost-management.md`](references/aws-cloud-cost-management.md) — Set up Datadog Cloud Cost Management for AWS by configuring a Cost and Usage Report and provisioning the S3 bucket, bucket policy, IAM read policy, role... _(+3 supporting files)_
