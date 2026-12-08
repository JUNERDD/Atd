---
name: workers-best-practices
description: Applies Cloudflare Workers production best practices when authoring, reviewing, or configuring Workers, covering compatibility dates, observability, bindings, streaming, and runtime safety.
license: Apache-2.0
---

# Cloudflare Workers Best Practices

Adapted from the official Cloudflare Agent Skills repository (`https://github.com/cloudflare/skills`, Apache-2.0, Copyright Cloudflare, Inc.).

## Baseline Verification

Prefer verifying against the project's installed Wrangler version, generated `Env` types, and current Cloudflare documentation over relying on memory. Never assume a newer type package overrides the project's configured `compatibility_date`.

## Configuration and Observability

- **Keep `compatibility_date` current**: Use the current date for new Workers and update existing Workers intentionally after reviewing runtime changes and running tests.
- **Enable logs and traces for production**: Configure both `observability.enabled = true` and `observability.traces.enabled = true` (the top-level flag alone does not enable traces). Emit structured JSON logs and tune sampling for traffic volume.
- **Keep bindings typed**: Regenerate TypeScript bindings with `wrangler types` whenever bindings change instead of casting `env` to `any`.
- **Keep secrets out of config files**: Store sensitive credentials as Workers Secrets rather than plaintext `vars` in Wrangler configuration.

## Runtime Patterns

- **Respect request lifetime**: Pass background work to `ctx.waitUntil(...)` so promises complete cleanly after returning a response; avoid floating promises.
- **Avoid global mutable request state**: Workers isolates are reused across requests; never store per-user data in module-level globals.
- **Stream large payloads**: Prefer `TransformStream` and `ReadableStream` piping over buffering entire bodies in memory.
- **Place compute near regional databases**: For Workers executing sequential queries against a single regional database, configure explicit placement aligned with the database region.
