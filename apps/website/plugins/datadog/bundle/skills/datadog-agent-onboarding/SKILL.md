---
name: datadog-agent-onboarding
description: 'Install the Datadog Agent on Kubernetes, Docker, ECS, Linux, macOS, and Windows, and configure AWS, Azure, GCP, RDS DBM, and RUM/Error Tracking integrations.'
license: MIT
source: https://github.com/datadog-labs/agent-skills
---

# Datadog Agent & Cloud Integrations

Provides step-by-step Datadog Agent deployment playbooks across containers, Kubernetes, and hosts, plus AWS/Azure/GCP integrations, log forwarding, Database Monitoring, and RUM/error tracking setup.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/account-setup.md`](references/account-setup.md) — Ensure the user has an authenticated Datadog account with a valid DD_API_KEY on the right region before any Datadog setup or instrumentation. Detects... _(+2 supporting files)_
- [`references/agent-install-kubernetes.md`](references/agent-install-kubernetes.md) — Installs the Datadog Agent on a Kubernetes cluster - EKS (including Fargate), AKS, GKE (including Autopilot), OpenShift, Oracle OKE, VMware Tanzu (TKG),... _(+4 supporting files)_
- [`references/agent-install-docker.md`](references/agent-install-docker.md) — Install the Datadog Agent on a Docker host - standalone Docker (Linux or Windows) or Docker Compose - with infrastructure metrics, container logs, APM, and... _(+4 supporting files)_
- [`references/agent-install-ecs.md`](references/agent-install-ecs.md) — Adds the Datadog Agent to an Amazon ECS service by editing the task definitions in the repository, and always sets up infrastructure metrics, logs and APM... _(+6 supporting files)_
- [`references/agent-install-linux.md`](references/agent-install-linux.md) — Install the Datadog Agent on Linux hosts - one machine or a fleet - with cloud rollouts (AWS Systems Manager, GCP VM Manager, Azure Run Command),... _(+1 supporting files)_
- [`references/agent-install-macos.md`](references/agent-install-macos.md) — Install the Datadog Agent on a macOS machine with the macOS installer, with infrastructure metrics, logs, and APM trace intake on by default, plus optional...
- [`references/agent-install-windows.md`](references/agent-install-windows.md) — Install the Datadog Agent on Windows Server hosts - a single machine or a fleet - with support for cloud rollouts (AWS Systems Manager, GCP VM Manager,...
- [`references/aws-integration.md`](references/aws-integration.md) — Set up the Datadog AWS integration with the CloudFormation quickstart - the same pinned main_workflow.yaml stack the Datadog UI links to, driven through the... _(+6 supporting files)_
- [`references/azure-integration.md`](references/azure-integration.md) — Set up the Datadog Azure integration with Terraform - creates an Entra ID app registration and service principal, assigns Monitoring Reader across the... _(+5 supporting files)_
- [`references/gcp-integration.md`](references/gcp-integration.md) — Set up the Datadog Google Cloud integration with Terraform - creates a service account in the host project, lets Datadog's delegate principal impersonate it... _(+1 supporting files)_
- [`references/dbm-rds-postgres.md`](references/dbm-rds-postgres.md) — Set up Datadog Database Monitoring (DBM) for a standalone PostgreSQL instance on AWS RDS (not Aurora) - enable pg_stat_statements on the instance's... _(+3 supporting files)_
- [`references/instrument-rum.md`](references/instrument-rum.md) — Instruments web and React Native apps with Datadog RUM. Creates the RUM application in Datadog or turns RUM on for an existing one, detects the framework,... _(+11 supporting files)_
- [`references/instrument-error-tracking.md`](references/instrument-error-tracking.md) — Sets up Datadog Browser Error Tracking for a web app that runs the Datadog RUM Browser SDK. Turns error processing on for the app's RUM application,... _(+2 supporting files)_
- [`references/instrument-lambda.md`](references/instrument-lambda.md) — Use this skill whenever the user wants Datadog monitoring, tracing, metrics, or logs on AWS Lambda functions or a serverless app on AWS, for example "add... _(+17 supporting files)_
- [`references/pagerduty-onboarding.md`](references/pagerduty-onboarding.md) — Connects PagerDuty to Datadog so Datadog monitors can trigger and resolve incidents on the user's PagerDuty services. Checks which PagerDuty services are... _(+1 supporting files)_
- [`references/slack-integration.md`](references/slack-integration.md) — Connects a commercial Slack workspace to Datadog and adds a channel to it, so the user can receive Datadog alerts and notifications in Slack and talk to... _(+1 supporting files)_
