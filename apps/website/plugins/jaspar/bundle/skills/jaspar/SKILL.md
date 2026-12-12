---
name: jaspar
description: Query the public ELIXIR JASPAR REST API v1 for curated transcription factor binding profiles (PFM/PWM/MEME/JASPAR formats), TF structural classes, taxonomic groups, and latest non-redundant CORE motifs. Use when retrieving transcription factor binding motifs or exporting PFM matrices for sequence scanning. Skip for ChIP-seq peak tracks (use ENCODE).
license: MIT
---

# JASPAR Public REST API (ELIXIR)

Use the official ELIXIR JASPAR REST API v1 (`https://jaspar.elixir.no/api/v1/`) to search curated transcription factor binding profiles and download position frequency matrices (PFMs).

## Upstream Attribution & Licensing Boundary

- Official API docs: https://jaspar.elixir.no/api/v1/docs/
- **Strict Boundary**: While JASPAR's web platform codebase is `GPL-3.0`, this MIT skill queries only the public remote REST API and embeds **zero** upstream platform code.

## Core Endpoints

1. **Search CORE Non-Redundant Motifs**:
   - `GET https://jaspar.elixir.no/api/v1/matrix/?search=<TF_NAME>&collection=CORE&tax_group=vertebrates&version=latest&format=json`
2. **Retrieve Matrix Details & PFM**:
   - JSON: `GET https://jaspar.elixir.no/api/v1/matrix/<MA_ID>/?format=json` (e.g., `MA0139.2` for CTCF)
   - MEME format (ready for FIMO/MEME Suite): `GET https://jaspar.elixir.no/api/v1/matrix/<MA_ID>/?format=meme`
   - JASPAR / TRANSFAC format: `?format=jaspar` or `?format=transfac`.
3. **List TF Taxa & Releases**:
   - `GET https://jaspar.elixir.no/api/v1/taxon/`

## Best Practices

- Default to `collection=CORE&version=latest` to avoid deprecated motif versions unless reproducing an older study.
- Report the exact versioned `matrix_id` (e.g., `MA0139.2`), TF class/family, validation source (ChIP-seq, HT-SELEX), and UniProt link.
