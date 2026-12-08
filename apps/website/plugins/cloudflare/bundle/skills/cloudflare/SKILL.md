---
name: cloudflare
description: Guides architecture and product selection across Cloudflare Workers, storage, AI, networking, and security, and helps diagnose Cloudflare edge errors such as 52x, 1xxx, or 403 responses to separate origin issues from edge configuration.
license: Apache-2.0
---

# Discover and Build with Cloudflare

Adapted from the official Cloudflare Agent Skills repository (`https://github.com/cloudflare/skills`, Apache-2.0, Copyright Cloudflare, Inc.).

## Product Selection Approach

Start from the application workload, latency budget, and consistency requirements, then match the minimal set of Cloudflare primitives:

- **Compute**: Use Cloudflare Workers for stateless HTTP/WebSocket handlers and scheduled jobs; use Durable Objects when strong per-entity coordination, stateful WebSockets, or serialized writes are required; use Workflows for multi-step durable execution with retries.
- **Storage**: Choose KV for read-heavy globally cached key-value data, D1 for relational SQLite workloads, R2 for S3-compatible object storage with zero egress fees, and Queues for asynchronous background buffering.
- **AI and Edge Routing**: Use Workers AI for serverless model inference, AI Gateway for caching, rate limiting, and provider observability, and Vectorize for semantic retrieval.
- **Frontend Tooling**: For new Workers and supported Vite-based web applications, prefer the Cloudflare Vite plugin; preserve existing toolchains during unrelated edits.

## CLI Selection

- When a project already contains `wrangler.jsonc`, `wrangler.json`, or `wrangler.toml` without `cloudflare.config.ts`, use Wrangler for local development and deployment.
- For greenfield projects or resource workflows, verify which Cloudflare CLI is already configured before introducing a new configuration format.

## Diagnosing Edge Errors

When a proxied domain returns a Cloudflare error page (`52x`, `1xxx`, or edge `403`):

1. Inspect the exact status code, Ray ID, and response headers to distinguish origin timeouts/TLS mismatches (`520`–`526`) from WAF/Bot/Access blocks (`403`) or DNS/routing misconfigurations (`1xxx`).
2. Verify origin health directly before changing edge rules.
3. Confirm SSL/TLS encryption mode (`Full (strict)` preferred) and DNS proxy status before modifying firewall policies.
