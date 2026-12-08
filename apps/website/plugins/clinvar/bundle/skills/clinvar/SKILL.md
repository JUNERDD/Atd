---
name: clinvar
description: Query NIH/NCBI ClinVar via official E-utilities endpoints for human genetic variant clinical significance (Pathogenic, Likely Pathogenic, VUS, Benign), review status stars, submitted phenotypes, and germline/somatic classifications. Use when checking clinical pathogenicity interpretations of human variants. Skip for population allele frequencies (use gnomAD).
license: MIT
---

# ClinVar Official API (NCBI E-utilities)

Use the official NIH/NCBI E-utilities endpoints (`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/`) with `db=clinvar` to query clinical variant classifications, review star ratings, and associated conditions.

## Upstream Attribution & Data License

- Official documentation: https://www.ncbi.nlm.nih.gov/clinvar/docs/maintenance_use/#api
- ClinVar records are maintained by NIH/NCBI (Public Domain).
- Skill licensed under MIT.

## Core Endpoints

1. **Search ClinVar Variation IDs (`esearch.fcgi`)**:
   - `GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=clinvar&term=BRCA1[gene]+AND+clinsig_pathogenic[prop]&retmode=json&retmax=20`
   - Also supports HGVS strings, rsIDs (`rs80357906[rs]`), or genomic intervals.
2. **Fetch Structured Summaries (`esummary.fcgi`)**:
   - `GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=clinvar&id=<variation_ids>&retmode=json`
   - Key fields: `germline_classification.description`, `germline_classification.review_status`, `trait_set`, `variation_set`, `oncogenicity_classification`.
3. **Detailed XML (`efetch.fcgi`)**:
   - `GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=clinvar&rettype=vcv&is_variationid&id=<vcv_id>`

## Clinical Reporting Discipline

- Always report **Variation ID (VCV)**, **clinical significance**, **review status (star level 0–4)**, **last evaluated date**, and **associated condition**.
- Highlight conflicting interpretations explicitly and note that ClinVar records are informational rather than a standalone clinical diagnosis.
- Respect NCBI rate limits (3 req/s default; 10 req/s with local `NCBI_API_KEY`).
