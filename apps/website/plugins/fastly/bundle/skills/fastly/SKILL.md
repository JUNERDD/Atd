---
name: fastly
description: Guides Fastly CDN and Compute service inspection, cache purging, VCL and Compute configuration review, and edge performance troubleshooting.
license: MIT
---

# Fastly Edge and CDN Workflows

Adapted from the official Fastly Agent Toolkit (`https://github.com/fastly/fastly-agent-toolkit`, MIT License, Copyright Fastly, Inc.).

## Working Safely with Fastly Services

- **Inspect active versions first**: Always verify the active service version, backends, domains, dictionaries, and ACLs before proposing configuration edits.
- **Prefer targeted cache invalidation**: Use surrogate-key purges or single-URL soft purges instead of purge-all whenever possible to protect origin capacity.
- **Validate VCL and Compute locally**: Test VCL logic and Compute packages against realistic request/response headers, cache TTLs, and `Surrogate-Control` vs `Cache-Control` separation before activating a new service version.
- **Observability and security**: Inspect real-time stats, cache hit ratios, and origin error rates to distinguish edge misconfiguration from upstream origin degradation.
