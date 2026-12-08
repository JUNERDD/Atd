---
name: azure-advisor
description: Applies Microsoft Azure Advisor best practices to evaluate reliability, security, operational excellence, performance, and cost recommendations across Azure subscriptions.
license: MIT
---

# Azure Advisor Review

Adapted from the official Microsoft Skills repository (`https://github.com/microsoft/skills`, MIT License, Copyright Microsoft Corporation).

## Assessment Approach

- **Scope cleanly**: Confirm target subscription, resource group, and workload criticality before ranking recommendations.
- **Prioritize by business impact**: Address High-impact Reliability (single points of failure, missing zone redundancy, backup gaps) and Security findings before low-impact tuning.
- **Actionable remediation**: For each recommendation, report the affected resource, root risk, concrete remediation step (Bicep/Terraform/CLI change), and expected downtime or cost delta.
- **Verify identity and least privilege**: Rely on `DefaultAzureCredential` and role-based access control rather than embedded storage keys or broad Owner assignments.
