---
name: postman-mocking-simulation
description: 'Mock unbuilt APIs, simulate multi-service HTTP dependencies and failure modes, parameterize variables safely, and drive tests from datasets.'
license: Apache-2.0
source: https://github.com/postmanlabs/postman-plugin
---

# Postman Mocking, Simulation & Datasets

Guides building mock servers, simulating downstream dependencies (including failures), managing environment/global variables without leaking secrets, and driving runs from datasets.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/api-mocking.md`](references/api-mocking.md) — Use when something needs an API that isn't built or reachable yet (a frontend, client or demo), when other teams should build against your API before it...
- [`references/api-simulation.md`](references/api-simulation.md) — Use when you add or change code that calls other services and need to run it, test it, prove a fix or reproduce an upstream failure (timeouts, 5xx, 409,... _(+2 supporting files)_
- [`references/datasets.md`](references/datasets.md) — Use when a collection run, mock, simulation, monitor or load test needs many rows from CSV, JSON or spreadsheet files or a Postgres, MySQL, SQL Server or... _(+2 supporting files)_
- [`references/variables.md`](references/variables.md) — Use when parameterizing requests across environments, choosing variable scopes, chaining values in scripts, or referencing credentials without committing or...
