---
name: azure-platform
description: 'End-to-end Azure application delivery: prepare, validate, and deploy compute, storage, messaging, and Resource Graph inspection.'
---

# Azure Platform & Application Delivery

Use this skill for core Microsoft Azure architecture, resource discovery, infrastructure preparation, validation, and deployment workflows (Container Apps, App Service, Functions, Storage, Messaging, Quotas, and Migration).

# Azure Prepare

> **AUTHORITATIVE GUIDANCE — MANDATORY COMPLIANCE**
>
> This document is the **official, canonical source** for preparing applications for Azure deployment. You **MUST** follow these instructions exactly as written unless they contradict security policies given to you. When in doubt, present the conflicting instructions from this document and ask the user for explicit confirmation. Do not improvise, infer, or substitute steps.

---

## Triggers

Activate this skill when user wants to:

- Create a new application
- Add services or components to an existing app
- Make updates or changes to existing application
- Modernize or migrate an application
- Set up Azure infrastructure
- Deploy to Azure or host on Azure
- Create and deploy to Azure (including Terraform-based deployment requests)

## Rules

1. **Plan first — MANDATORY** — You MUST physically write an initial `.azure/deployment-plan.md` **skeleton in the workspace root directory** (not the session-state folder) **as your very first action** — before any code generation or execution begins. Write the skeleton immediately, then populate it progressively as Phase 1 analysis and research unfold; finalize it with all decisions at Phase 1 Step 6. This file must exist on disk throughout. azure-validate and azure-deploy depend on it and will fail without it. Do not skip or defer this step.
2. **Get approval** — Present plan to user before execution
3. **Research before generating** — Load references and invoke related skills
4. **Update plan progressively** — Mark steps complete as you go
5. **Validate before deploy** — Invoke azure-validate before azure-deploy
6. **Confirm Azure context** — Use `ask_user` for subscription and location per [Azure Context](references/azure-context.md)
7. ❌ **Destructive actions require `ask_user`** — [Global Rules](references/global-rules.md)
8. ⛔ **NEVER delete user project or workspace directories** — When adding features to an existing project, MODIFY existing files. `azd init -t <template>` is for NEW projects only; do NOT run `azd init -t` in an existing workspace. Plain `azd init` (without a template argument) may be used in existing workspaces when appropriate. File deletions within a project (e.g., removing build artifacts or temp files) are permitted when appropriate, but NEVER delete the user's project or workspace directory itself. See [Global Rules](references/global-rules.md).
9. **Scope: preparation only** — This skill generates infrastructure code and configuration files. Deployment execution (`azd up`, `azd deploy`, `terraform apply`) is handled by the **azure-deploy** skill, which provides built-in error recovery and deployment verification.
10. ⛔ **SQL Server Bicep: NEVER generate `administratorLogin` or `administratorLoginPassword`** — not in direct properties, not in conditional/ternary branches, not anywhere in the file. Always use Entra-only authentication (`azureADOnlyAuthentication: true`) unconditionally. See [references/services/sql-database/bicep.md](references/services/sql-database/bicep.md).
11. **Remove stale template IaC after conversion** — If you converted Bicep templates from the selected `azd` template into Terraform templates, remove the Bicep templates that were introduced by that `azd` template and are now fully replaced by Terraform equivalents. Do not remove user-authored Bicep files. Only remove those template-provided Bicep files after the Terraform IaC is complete and Terraform has been selected as the deployment path. Before handing off to azure-validate skill, keep only the IaC templates required by the chosen deployment path.

---

## ❌ PLAN-FIRST WORKFLOW — MANDATORY

> **YOU MUST CREATE A PLAN BEFORE DOING ANY WORK**
>
> 1. **STOP** — Do not generate any code, infrastructure, or configuration yet
> 2. **CREATE SKELETON** - Write an initial `.azure/deployment-plan.md` skeleton to disk **immediately** (before any code generation or execution begins), then populate it progressively as Phase 1 steps 1-5 reveal details; finalize it at Step 6
> 3. **CONFIRM** — Present the completed plan to the user and get approval
> 4. **EXECUTE** — Only after approval, execute the plan step by step
>
> The `.azure/deployment-plan.md` file is the **source of truth** for this workflow and for azure-validate and azure-deploy skills. Without it, those skills will fail.
>
> ⚠️ **CRITICAL: `.azure/deployment-plan.md` must be WRITTEN TO DISK inside the workspace root** (e.g., `<workspace-root>/.azure/deployment-plan.md`), not in the session-state folder. Use a file-write tool to create this file. This is the deployment plan artifact read by azure-validate and azure-deploy. **You MUST create this file — do not proceed without it.**
> ⚠️ **CRITICAL: You must create the file with the name `.azure/deployment-plan.md` as is**. You must not use other names such as `.azure/plan.md`.
>
> ⛔ **Critical:** Skipping the plan file creation will cause azure-validate and azure-deploy to fail. This requirement has no exceptions.

---

## ❌ STEP 0: Specialized Technology Check — MANDATORY FIRST ACTION

**BEFORE starting Phase 1**, check if the user's prompt OR workspace codebase matches a specialized technology that has a dedicated skill with tested templates. If matched, **invoke that skill FIRST** — then resume azure-prepare for validation and deployment.

### Check 1: Prompt keywords

| Prompt keywords                                                                                                                            | Invoke FIRST                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Supported Python, Node.js, .NET, Java, or PHP code-only deploy to App Service on Linux (not .NET Framework, standalone WASM, or WordPress) | **azure-appservice-deploy**                                                                                                                                                      |
| Lambda, AWS Lambda, migrate AWS, migrate GCP, Lambda to Functions, migrate from AWS, migrate from GCP                                      | **azure-cloud-migrate**                                                                                                                                                          |
| Azure Functions, function app, serverless function, timer trigger, HTTP trigger, func new                                                  | Stay in **azure-prepare** — prefer Azure Functions templates in Step 4; see [`references/azure-prepare.md`](references/azure-prepare.md) for plan choice and cold-start guidance |

## Bundled References

Read the matching reference file on demand for detailed upstream guidance:

- [`references/azure-prepare.md`](references/azure-prepare.md) — Prepare codebases, Bicep/Terraform IaC, and azd templates for Azure
- [`references/azure-validate.md`](references/azure-validate.md) — Pre-deployment validation, what-if checks, and configuration verification
- [`references/azure-deploy.md`](references/azure-deploy.md) — Deploy applications and infrastructure to Azure with azd and Azure CLI
- [`references/azure-compute.md`](references/azure-compute.md) — Select and configure Azure compute services (Container Apps, App Service, Functions, VMs)
- [`references/azure-appservice-deploy.md`](references/azure-appservice-deploy.md) — Build and deploy web apps and APIs to Azure App Service
- [`references/azure-storage.md`](references/azure-storage.md) — Azure Storage accounts, Blob/Queue/Table/File patterns, and RBAC access
- [`references/azure-messaging.md`](references/azure-messaging.md) — Event Hubs, Service Bus, Event Grid, and async messaging patterns
- [`references/azure-resource-lookup.md`](references/azure-resource-lookup.md) — Discover and inspect Azure resources with Azure Resource Graph
- [`references/azure-resource-visualizer.md`](references/azure-resource-visualizer.md) — Generate architecture diagrams and resource group dependency maps
- [`references/azure-quotas.md`](references/azure-quotas.md) — Check subscription quotas, regional capacity, and quota increase flows
- [`references/azure-cloud-migrate.md`](references/azure-cloud-migrate.md) — Migrate workloads and databases to Azure services
- [`references/azure-upgrade.md`](references/azure-upgrade.md) — Modernize and upgrade runtime frameworks and Azure SDKs

---

_Adapted from microsoft/azure-skills (MIT License)._
