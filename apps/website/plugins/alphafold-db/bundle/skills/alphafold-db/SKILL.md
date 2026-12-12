---
name: alphafold-db
description: Fetch predicted 3D protein structures (mmCIF/PDB), per-residue pLDDT confidence scores, and Predicted Aligned Error (PAE) JSON matrices from the official Google DeepMind and EMBL-EBI AlphaFold Protein Structure Database API. Use when inspecting AlphaFold structural predictions or domain confidence for a UniProt accession. Skip when experimental cryo-EM or X-ray structures from RCSB PDB are required.
license: MIT
---

# AlphaFold Protein Structure Database API

Use the official Google DeepMind & EMBL-EBI AlphaFold DB REST API (`https://alphafold.ebi.ac.uk/api/`) to retrieve predicted 3D structures, confidence summaries, and PAE matrices by UniProt accession.

## Upstream Attribution & Data License

- Official API docs: https://alphafold.ebi.ac.uk/api-docs
- AlphaFold DB predicted structures and confidence data are published under `CC-BY-4.0` (credit Google DeepMind & EMBL-EBI).
- Skill licensed under MIT.

## Core Endpoints

1. **Prediction Metadata & Download URLs**:
   - `GET https://alphafold.ebi.ac.uk/api/prediction/<UNIPROT_ACCESSION>`
   - Returns model version, `cifUrl`, `pdbUrl`, `paeImageUrl`, `paeDocUrl`, `globalMetricValue` (mean pLDDT), and fraction of very-high/confident/low/very-low residues.
2. **Summary Endpoint**:
   - `GET https://alphafold.ebi.ac.uk/api/uniprot/summary/<UNIPROT_ACCESSION>.json`
3. **Download Structure & PAE**:
   - Fetch `cifUrl` (preferred over legacy PDB for large proteins) or `paeDocUrl` to inspect inter-domain packing confidence numerically.

## Scientific Interpretation Guardrails

- Always report AlphaFold pLDDT confidence bands: **>90** (very high), **70–90** (confident), **50–70** (low), **<50** (very low / often intrinsically disordered).
- Never claim relative domain orientations are confident without inspecting PAE (`paeDocUrl`); clearly distinguish predicted models from experimental PDB coordinates.
