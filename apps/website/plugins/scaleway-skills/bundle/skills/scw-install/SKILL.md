---
name: scw-install
description: Guides installing, configuring, and verifying the official Scaleway CLI (scw) across macOS, Linux, and Windows, and operating Scaleway cloud resources cleanly.
license: Apache-2.0
---

# Scaleway CLI Setup and Workflows

Adapted from the official Scaleway Skills repository (`https://github.com/scaleway/scaleway-skills`, Apache-2.0, Copyright Scaleway).

## Installing the Scaleway CLI

1. **Detect platform and architecture**: Check OS (`Darwin`, `Linux`, or Windows) and CPU architecture (`arm64` or `x86_64`).
2. **Install via package manager or GitHub Releases**:
   - On macOS: install via Homebrew (`brew install scw`) or download the matching release binary from `https://github.com/scaleway/scaleway-cli/releases`.
   - On Linux/Windows: download the official release binary matching the platform and verify checksums before placing it on `PATH`.
3. **Initialize profile**: Run `scw init` to configure project ID, default zone/region (such as `fr-par` or `nl-ams`), and API keys stored in `~/.config/scw/config.yaml`.
4. **Verify readiness**: Confirm access with `scw version` and `scw info` before executing Instance, Kapsule, Serverless Functions/Containers, or Object Storage commands.

## Safe Operations

- Scope commands with explicit `zone` or `region` flags when working across multiple European regions.
- Inspect current state (`list` / `get`) before running destructive operations such as instance termination or volume deletion.
