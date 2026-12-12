---
name: launchdarkly-feature-flags
description: 'Create, target, roll out, audit, reconcile drift, manage approval requests, and safely clean up LaunchDarkly feature flags in code and production.'
license: Apache-2.0
source: https://github.com/launchdarkly/ai-tooling
---

# LaunchDarkly Feature Flag Lifecycle

Covers the full LaunchDarkly feature flag lifecycle: deciding whether to flag changes, creating flags, configuring targeting and guarded rollouts, approval requests, drift reconciliation, and safe flag cleanup.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/flag-discovery.md`](references/flag-discovery.md) — Audit your LaunchDarkly feature flags to understand the landscape, find stale or launched flags, and assess removal readiness. Use when the user asks about... _(+2 supporting files)_
- [`references/flag-create.md`](references/flag-create.md) — Create and configure LaunchDarkly feature flags in a way that fits the existing codebase. Use when the user wants to create a new flag, wrap code in a flag,... _(+2 supporting files)_
- [`references/flag-targeting.md`](references/flag-targeting.md) — Control LaunchDarkly feature flag targeting including toggling flags on/off, percentage rollouts, targeting rules, individual targets, and copying flag... _(+4 supporting files)_
- [`references/guarded-rollout.md`](references/guarded-rollout.md) — Configure guarded rollouts with progressive traffic increases, metric monitoring, and automatic rollback. Use when releasing features gradually with safety...
- [`references/flag-cleanup.md`](references/flag-cleanup.md) — Safely remove a feature flag from code while preserving production behavior. Use when the user wants to remove a flag from code, delete flag references, or... _(+2 supporting files)_
- [`references/flag-drift.md`](references/flag-drift.md) — Detect and reconcile drift between a feature flag's in-code SDK fallback default and its LaunchDarkly default rule (fallthrough). Use when a flag's default... _(+2 supporting files)_
- [`references/approval-requests.md`](references/approval-requests.md) — Request, follow up on, and apply LaunchDarkly approval requests for flag, segment, and AgentControl Config changes. Use when a change needs approval, when...
- [`references/flag-command.md`](references/flag-command.md) — Resolve `/flag` style requests into the right LaunchDarkly flag lookup flow. Use when the user types `/flag`, asks to quickly find a flag by name/key, wants...
- [`references/should-flag-change.md`](references/should-flag-change.md) — Decide whether a committed code change should ship behind a LaunchDarkly feature flag. Use when a developer asks whether a change should be behind a flag,... _(+9 supporting files)_
- [`references/flag-and-release-change.md`](references/flag-and-release-change.md) — Drive a pull request's change end to end: decide it's flag-worthy, create the guarding flag, wire the new code path behind it on the PR branch, and start a... _(+1 supporting files)_
- [`references/flag-release.md`](references/flag-release.md) — Start the release of an existing LaunchDarkly flag that guards a pull request's change, from the project's flag release plan, or from each environment's... _(+1 supporting files)_
- [`references/should-auto-approve.md`](references/should-auto-approve.md) — Rates a committed code change's review risk as low, medium or high by a fixed decision graph (low can be approved without a human; medium and high need... _(+1 supporting files)_
- [`references/qualitative-feedback-setup.md`](references/qualitative-feedback-setup.md) — Integrate LaunchDarkly qualitative user feedback into a JavaScript/TypeScript codebase. Guides framework and design system detection, builds the... _(+5 supporting files)_
