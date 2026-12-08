---
name: secure-endpoint
description: Guides securing ngrok endpoints with Traffic Policy rules for OAuth/OIDC sign-in, rate limiting, IP allowlists, header manipulation, and maintenance responses without changing app code.
license: MIT
---

# Secure Endpoints with ngrok Traffic Policy

Adapted from the official ngrok Agent Skills repository (`https://github.com/ngrok/skills`, MIT License, Copyright ngrok, Inc.).

## Common Policy Patterns

- **Identity gating (OAuth / OIDC)**: Require provider login on `on_http_request` and verify email domain or identity claims with a follow-up `deny` expression for unauthorized users.
- **Rate limiting**: Apply `rate-limit` actions keyed by client IP or API header with conservative burst and window thresholds to protect local or origin services.
- **IP restrictions**: Use `restrict-ips` with explicit CIDR allowlists for webhook providers or internal engineering networks.
- **Header hygiene and maintenance mode**: Inject security headers or return explicit `503` custom responses during maintenance windows directly at the edge.

Validate Traffic Policy YAML syntax and test against a non-production endpoint before applying rules to production traffic.
