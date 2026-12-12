---
name: ensembl
description: Query the official EMBL-EBI Ensembl REST API for gene/transcript coordinates, canonical MANE transcripts, Compara homology/orthologs, cross-assembly coordinate mapping (GRCh37/GRCh38), and Variant Effect Predictor (VEP) annotations. Use when annotating genomic coordinates, transcripts, or variants across species. Skip for clinical pathogenicity classifications (use ClinVar).
license: MIT
---

# Ensembl REST API

Use the official EMBL-EBI Ensembl REST API (`https://rest.ensembl.org` for GRCh38 and `https://grch37.rest.ensembl.org` for GRCh37) to inspect genes, transcripts, homology, coordinate mappings, and VEP variant consequences.

## Upstream Attribution & License

- Official documentation: https://rest.ensembl.org/
- Ensembl code and data are released under `Apache-2.0` / `CC-BY-4.0`.
- Skill licensed under MIT.

## Core Endpoints

Always pass `-H "Content-Type: application/json"` (or `?content-type=application/json`).

1. **Gene & Transcript Lookup**:
   - `GET https://rest.ensembl.org/lookup/symbol/homo_sapiens/<SYMBOL>?expand=1` (includes canonical/MANE transcripts and exon coordinates).
   - `GET https://rest.ensembl.org/lookup/id/<ENSG_OR_ENST>?expand=1`
2. **Variant Effect Predictor (VEP)**:
   - HGVS: `GET https://rest.ensembl.org/vep/human/hgvs/<HGVS_NOTATION>` (e.g., `BRAF:p.Val600Glu` or `9:g.107545939A>T`)
   - rsID: `GET https://rest.ensembl.org/vep/human/id/<rsID>`
   - Batch POST up to 200 variants to `POST https://rest.ensembl.org/vep/human/hgvs`.
3. **Cross-Species Orthologs (Compara)**:
   - `GET https://rest.ensembl.org/homology/symbol/human/<SYMBOL>?target_species=mouse;type=orthologues`
4. **Coordinate Assembly Mapping**:
   - `GET https://rest.ensembl.org/map/human/GRCh37/<chr>:<start>..<end>:1/GRCh38`

## Rate Limits & Accuracy

- Respect Ensembl rate limits (~15 requests/sec; honor `Retry-After` on HTTP 429) and prefer POST batch endpoints for >5 queries.
- Always explicitly state the genome assembly (`GRCh38` vs `GRCh37`) and transcript ID (highlighting MANE Select when present).
