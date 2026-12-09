---
name: cockroachdb-security-governance
description: 'Audit CockroachDB Cloud and CIS Benchmark security posture, harden RBAC privileges, configure CMEK, private connectivity, IP allowlists, SSO/SCIM, and audit logs.'
license: Apache-2.0
source: https://github.com/cockroachdb/claude-plugin
---

# CockroachDB Security, Compliance & Governance

Provides CockroachDB security hardening, auditing, compliance documentation, encryption, identity federation, and network isolation playbooks.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/auditing-cis-benchmark.md`](references/auditing-cis-benchmark.md) — Audits a self-hosted CockroachDB cluster against the CIS CockroachDB Benchmark v1.0.0 Level 1 controls. Supports two audit depths — quick automated scans... _(+3 supporting files)_
- [`references/auditing-cloud-cluster-security.md`](references/auditing-cloud-cluster-security.md) — Audits the security posture of a CockroachDB cluster (Cloud or self-hosted) across network, authentication, authorization, encryption, audit logging, and... _(+4 supporting files)_
- [`references/configuring-audit-logging.md`](references/configuring-audit-logging.md) — Configures SQL audit logging on CockroachDB clusters to capture security-relevant events including authentication, privilege changes, and sensitive data... _(+1 supporting files)_
- [`references/configuring-ip-allowlists.md`](references/configuring-ip-allowlists.md) — Configures and hardens IP allowlists for CockroachDB Cloud clusters to restrict network access to authorized CIDR ranges. Use when tightening network... _(+1 supporting files)_
- [`references/configuring-log-export.md`](references/configuring-log-export.md) — Configures log and metric export for CockroachDB Cloud clusters to external monitoring services including AWS CloudWatch, GCP Cloud Logging, and Datadog.... _(+1 supporting files)_
- [`references/configuring-private-connectivity.md`](references/configuring-private-connectivity.md) — Configures private network connectivity for CockroachDB Cloud clusters including AWS PrivateLink, GCP Private Service Connect, Azure Private Link, egress... _(+2 supporting files)_
- [`references/configuring-sso-and-scim.md`](references/configuring-sso-and-scim.md) — Configures SSO authentication and SCIM 2.0 provisioning for CockroachDB across four distinct layers — Cloud Console SSO (SAML/OIDC), DB Console SSO (OIDC),... _(+1 supporting files)_
- [`references/enabling-cmek-encryption.md`](references/enabling-cmek-encryption.md) — Enables Customer-Managed Encryption Keys (CMEK) on CockroachDB Cloud clusters with the Advanced plan and Advanced Security Add-on to give organizations... _(+1 supporting files)_
- [`references/enforcing-password-policies.md`](references/enforcing-password-policies.md) — Configures and enforces password policies on CockroachDB clusters including minimum length, complexity requirements, and hash cost settings. Use when... _(+1 supporting files)_
- [`references/hardening-user-privileges.md`](references/hardening-user-privileges.md) — Hardens CockroachDB user privileges by auditing and tightening role-based access control, reducing admin grants, restricting PUBLIC role permissions, and... _(+1 supporting files)_
- [`references/managing-tls-certificates.md`](references/managing-tls-certificates.md) — Manages TLS certificates for CockroachDB clusters including CA certificate configuration, client certificate authentication, certificate rotation, and... _(+2 supporting files)_
- [`references/preparing-compliance-documentation.md`](references/preparing-compliance-documentation.md) — Guides preparation of compliance documentation for CockroachDB Cloud deployments, covering SOC 2, PCI DSS, ISO 27001, HIPAA, and GDPR certifications. Use... _(+1 supporting files)_
