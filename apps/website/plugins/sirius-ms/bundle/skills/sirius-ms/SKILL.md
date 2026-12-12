---
name: sirius-ms
description: Orchestrate an externally installed SIRIUS 6 CLI or local SIRIUS OpenAPI server for high-resolution MS/MS molecular formula identification, ZODIAC, fragmentation trees, CSI:FingerID structure prediction, and CANOPUS compound class prediction. Use when de novo structure or class annotation of unknown small molecules is needed with a user-installed SIRIUS setup. Skip when only public library matching is needed or SIRIUS is not installed.
license: MIT
---

# SIRIUS Mass Spectrometry CLI & OpenAPI Workflow

Guide invocations of a **user-installed** SIRIUS 6 CLI (`sirius`) or local SIRIUS REST/OpenAPI service for de novo high-resolution MS/MS molecular formula annotation, fragmentation tree computation, CSI:FingerID structure prediction, and CANOPUS chemical class prediction.

## Upstream Attribution & Licensing Boundary

- Official documentation: https://v6.docs.sirius-ms.io/
- Official OpenAPI client reference: https://github.com/sirius-ms/sirius-client-openAPI
- **Strict License Boundary**: SIRIUS core software is licensed under `AGPL-3.0`, and Bright Giant GmbH cloud services (CSI:FingerID, CANOPUS) are free for non-commercial academic use and require a commercial subscription for commercial use. This MIT skill embeds **zero** SIRIUS source code or binaries—it only instructs how to invoke the user's own external installation.

## Core CLI Patterns

1. **Check Local Installation & Account Status**:
   - `sirius --version`
   - `sirius login --status` (verify academic/commercial cloud access before invoking `fingerid` or `canopus`).
2. **Local Formula & Fragmentation Trees (Offline)**:
   - `sirius -i input.mgf -o project.sirius formulas -p orbitrap --ppm-max 5`
3. **Full Cloud-Assisted Pipeline (Requires Valid SIRIUS Account & License)**:
   - `sirius -i input.mgf -o project.sirius config --IsotopeSettings.filter=true formulas zodiac fingerprints structures canopus write-summaries`
   - Inspect generated `formula_identifications.tsv`, `structure_identifications.tsv`, and `canopus_structure_summary.tsv`.
4. **Local OpenAPI Service Mode**:
   - Start headless REST API with `sirius --port 8080 rest -s` when driving batch jobs via official OpenAPI clients.

## Guardrails

- Always confirm whether the user's context is academic or commercial before running CSI:FingerID / CANOPUS cloud web services.
- Verify instrument profile (`orbitrap`, `qtof`, `fticr`) and ppm tolerance before running batch calculations.
