---
name: koyeb-deploy
description: Guides deploying and operating serverless containers, services, secrets, domains, and regional instances on Koyeb with clean build and health-check configurations.
license: MIT
---

# Deploying and Managing Services on Koyeb

Adapted from the official Koyeb Agent Skills repository (`https://github.com/koyeb/koyeb-skills`, MIT License, Copyright Koyeb).

## Deployment Checklist

- **Source and build configuration**: Verify whether the service deploys from a Git repository (buildpack or Dockerfile) or a prebuilt container image, and confirm the exposed container port matches the application's listening port.
- **Health checks and scaling**: Configure HTTP or TCP health checks on the active port so zero-downtime rollouts verify readiness before shifting traffic. Choose instance types and min/max scale bounds appropriate for cold-start tolerance and concurrency.
- **Secrets and environment**: Store API keys and database credentials as Koyeb Secrets and reference them in service environment definitions rather than embedding plaintext values in manifests.
- **Troubleshooting deployments**: Inspect build logs first for image or dependency failures, then inspect runtime instance logs and recent deployment events for crash loops, OOM kills, or failing readiness probes.
