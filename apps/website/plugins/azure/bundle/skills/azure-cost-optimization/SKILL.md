---
name: azure-cost-optimization
description: Guides Azure cloud cost analysis, rightsizing, idle resource cleanup, and commitment planning (Reservations and Savings Plans) without sacrificing workload reliability.
license: MIT
---

# Azure Cost Optimization

Adapted from the official Microsoft Skills repository (`https://github.com/microsoft/skills`, MIT License, Copyright Microsoft Corporation).

## FinOps Workflow

1. **Baseline spend drivers**: Break down costs by subscription, resource group, service meter, and environment tags to isolate the top spend contributors and anomalies.
2. **Eliminate waste first**: Identify unattached managed disks, idle public IPs, orphaned snapshots, oversized non-production SKUs, and always-on dev environments eligible for auto-shutdown.
3. **Rightsize before committing**: Rightsize App Service plans, VMs, AKS node pools, and databases based on observed CPU/memory utilization before purchasing Reserved Instances or Azure Savings Plans.
4. **Guardrails**: Recommend budget alerts and cost allocation tags so future regressions are caught early.
