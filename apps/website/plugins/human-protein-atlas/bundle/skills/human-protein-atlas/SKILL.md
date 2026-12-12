---
name: human-protein-atlas
description: Query the official Human Protein Atlas (HPA) public API for human protein expression across tissues, single-cell types, subcellular organelles, secretome/blood, and cancer pathology prognostic markers. Use when evaluating protein-level IHC staining, subcellular imaging localization, or tumor prognostic associations. Skip for cis-eQTLs (use GTEx).
license: MIT
---

# Human Protein Atlas (HPA) REST API

Use the official Human Protein Atlas data-access endpoints (`https://www.proteinatlas.org/`) to retrieve human tissue, single-cell, subcellular, blood, and cancer pathology protein profiles.

## Upstream Attribution & Data License

- Official data access docs: https://www.proteinatlas.org/about/help/dataaccess
- Human Protein Atlas data is licensed under `CC-BY-4.0` (credit Human Protein Atlas Consortium).
- Skill licensed under MIT.

## Core Endpoints

1. **Direct Gene JSON (by Ensembl Gene ID)**:
   - `GET https://www.proteinatlas.org/<ENSG_ID>.json` (e.g., `https://www.proteinatlas.org/ENSG00000141736.json` for ERBB2)
   - Contains tissue RNA/IHC levels, subcellular locations with reliability scores, single-cell cluster enrichment, secretome class, and TCGA cancer prognostic summary.
2. **Search & Column Download Endpoint**:
   - `GET https://www.proteinatlas.org/api/search_download.php?search=<QUERY>&format=json&columns=g,eg,up,rnats_s_m,scml,scl,pc&compress=no`
   - Useful column codes: `g` (Gene), `eg` (Ensembl), `up` (UniProt), `rnats_s_m` (RNA tissue specificity), `scml` (Subcellular main location), `pc` (Protein class).

## Best Practices

- Distinguish antibody-based IHC / immunofluorescence reliability tiers (`Enhanced`, `Supported`, `Approved`, `Uncertain`) from RNA-seq consensus nTPM values.
- Preserve CC-BY-4.0 Human Protein Atlas attribution when reporting pathology or localization findings.
