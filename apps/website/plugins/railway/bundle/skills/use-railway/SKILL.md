---
name: use-railway
description: Guides end-to-end Railway project workflows including environment management, service deployments, variable synchronization, database provisioning, and live log inspection.
license: MIT
---

# Railway Platform Workflows

Adapted from the official Railway Agent Skills repository (`https://github.com/railwayapp/railway-skills`, MIT License, Copyright Railway Corp.).

## Operational Workflow

1. **Establish project and environment context first**: Identify the target Railway workspace, project, environment (`production`, `staging`, PR preview), and service before mutating variables or triggering deployments.
2. **Inspect before changing**: Check the latest deployment status, build logs, and runtime logs to distinguish build-time failures (dependency install, missing build args, Nixpacks/Railpack detection) from startup crashes (port binding, missing `PORT` listener, invalid database URL).
3. **Environment variables and references**: Prefer Railway reference variables (such as `${{Postgres.DATABASE_URL}}`) to wire internal services instead of copying static credentials. Confirm whether variable changes require a redeploy.
4. **Networking and domains**: Bind web services to `0.0.0.0` on `process.env.PORT`, use private networking (`*.railway.internal`) for service-to-service traffic, and attach public domains only to externally facing services.
5. **Safe rollouts**: Validate changes in a non-production environment before promoting or modifying production variables and volumes.
