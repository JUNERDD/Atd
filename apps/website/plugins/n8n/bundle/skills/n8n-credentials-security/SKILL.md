---
name: n8n-credentials-security
description: Enforce secure credential storage, least-privilege authentication, and secret hygiene when configuring n8n nodes, HTTP Request steps, and external service connections.
license: Apache-2.0
---

# n8n Credentials and Security

Adapted from [n8n-io/skills](https://github.com/n8n-io/skills) (Apache-2.0 License, Copyright n8n GmbH).

## Credential Handling Rules

- Never place API keys, bearer tokens, passwords, or webhook secrets directly inside node text fields, expressions, or hardcoded headers.
- Use the native credential type for every built-in service node; for custom REST APIs on the HTTP Request node, attach a managed n8n credential (Generic OAuth2, Bearer Auth, Header Auth, or Basic Auth) so secrets remain encrypted outside exported workflow JSON.
- Scope credentials to the minimum permissions needed by the workflow and avoid sharing admin credentials across unrelated automations.

## Safe Expression and Webhook Boundaries

- Validate untrusted webhook input before passing values into database queries, shell commands, or dynamic URLs.
- Mask or omit sensitive fields when logging execution summaries or forwarding alerts to chat channels.
