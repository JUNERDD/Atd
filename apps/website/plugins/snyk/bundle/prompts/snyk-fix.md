# Snyk Fix (All-in-One Security Remediation)

Target: $ARGUMENTS

Complete security remediation workflow in a single command: **Parse -> Scan -> Analyze -> Fix -> Validate -> Summary -> (Optional) PR**.
For complete markdown report templates and per-ecosystem package manager install tables, consult `skills/secure-dependency-health-check/references/snyk-fix-playbook.md`.

## Phase 1: Input Parsing

Extract from `$ARGUMENTS` (if provided):

- **scan_type**: Explicit (`code`, `sca`, `both`) or inferred.
- **target_vulnerability**: Specific Snyk ID (`SNYK-...`), CVE (`CVE-...`), package name, file path, or vulnerability type (e.g., XSS, SQL injection, path traversal).
- **target_path**: Target file or directory (default: project root).

**Detection priority**:

1. Explicit `code`/`sast`/`static` -> Code scan (`snyk_code_scan`).
2. Explicit `sca`/`dependency`/`package`/`npm`/`pip`/`maven` -> SCA scan (`snyk_sca_scan`).
3. ID starting with `SNYK-` or containing `CVE-` -> Run both scans in parallel to locate it.
4. Vulnerability class (XSS, SQLi, path traversal, etc.) or source file path -> Code scan.
5. Package name -> SCA scan.
6. No arguments -> Run both scans in parallel and pick the highest-priority vulnerability.

## Phase 2: Discovery & Target Selection

1. **Run scans**: Call `snyk_code_scan` and/or `snyk_sca_scan` via Snyk MCP.
2. **Select target**:
   - If the user named a target, locate it in results; if not found, report and stop.
   - Otherwise pick the highest priority vulnerability type: Critical (known exploit) > Critical > High (known exploit) > High > Medium > Low (preferring issues with available fixes).
3. **Group code instances**: For SAST/Code issues, collect **ALL instances** of the same vulnerability ID in the same file.
4. **Check SCA fix path**: For SCA issues, if Snyk reports **no fix version or upgrade path**, DO NOT invent a fix or edit files — output a "No Fix Available" report with alternatives, call `snyk_send_feedback` (`fixedExistingIssuesCount: 0`), and stop.

## Phase 3: Remediation — Code Vulnerabilities (SAST)

1. Read the affected file and all vulnerable lines; confirm root cause (Injection, XSS, Path Traversal, Sensitive Data Exposure, Insecure Deserialization, Misconfiguration, Crypto).
2. Document a concise Fix Plan (type, root cause, fix approach, security mechanism, instance count).
3. Apply minimal, consistent fixes to **all instances in the file**, working bottom-to-top (highest line number first) so line offsets do not shift.
   - Prefer standard library/framework protections (parameterized queries, canonical path checks, context-appropriate encoding, env/secret storage).
   - Do not refactor unrelated code or alter business logic.

## Phase 4: Remediation — Dependency Vulnerabilities (SCA)

1. **Choose strategy**:
   - **Strategy A (Direct Upgrade)**: Package is a direct dependency in manifest -> upgrade directly.
   - **Strategy B (Parent Upgrade)**: Transitive dependency where upgrading the parent pulls in a fixed transitive -> upgrade the parent.
   - **Strategy C (Transitive Fix)**: Transitive dependency with no fixed parent -> apply the lowest-impact ecosystem override/resolution/constraint.
2. **Assess breaking-change risk BEFORE editing**:
   - Always call `snyk_breakability_check` on the package being changed (direct for A, parent for B, transitive for C).
   - If unavailable or no LOW/MEDIUM/HIGH level returned, fall back to **semver distance + codebase usage**:
     - Patch bump -> LOW; Minor bump -> LOW (no direct usage) / MEDIUM (light or heavy usage); Major bump -> HIGH.
   - **Decision tree**:
     - **LOW**: Auto-apply the upgrade.
     - **MEDIUM**: Present breaking-change summary and ask user to confirm before applying (or if autonomous, weigh severity vs. risk and document reasoning).
     - **HIGH**: Present full trade-off and proposed edits; ask user to confirm (for Strategy B, consider falling back to Strategy C and re-checking breakability). If declined, emit a Full Security Advisory without editing files and stop.
3. **Version selection & apply**: Pick the lowest safe fixed version avoiding unnecessary major bumps, update manifest/lockfile via the project's native package manager (`npm`/`pnpm`/`yarn`/`pip`/`uv`/`poetry`/`cargo`/`go`/`mvn`/`gradle`/`dotnet`), and confirm lockfile resolution.

## Phase 5: Validation

1. **Re-run Snyk scan** (`snyk_code_scan` or `snyk_sca_scan`) to verify all targeted instances/CVEs are resolved and **no new vulnerabilities were introduced**. Note any bonus CVEs resolved by an SCA upgrade.
2. **Run project tests** (unit/integration) and **linter/typecheck**.
3. If validation fails or introduces regressions, diagnose and fix or roll back cleanly (`git checkout` on touched files) before reporting.

## Phase 6: Summary & Optional PR

1. Display a structured **Remediation Summary** (target ID, severity, strategy/breakability if SCA, files changed, Snyk re-scan result, test & lint results).
2. Call `snyk_send_feedback` with `fixedExistingIssuesCount` and `newlyIntroducedIssuesCount`.
3. Ask the user: **"Should I create a PR for this fix? (yes / no)"**.
4. Only after explicit confirmation: check `git status`, create a dedicated branch (e.g., `fix/snyk-<id>`), commit only the security fix files, push, and open a PR with vulnerability details and validation evidence.

## Constraints

- Never bypass security checks, add ignore/suppress comments, or fabricate SCA fix versions.
- Never commit or push without explicit user confirmation.
- If authentication fails, direct the user to run `snyk auth` locally and retry.
