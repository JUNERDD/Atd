---
name: gtex
description: Query the official Broad Institute GTEx Portal REST API v2 for median gene expression (TPM) across 50+ normal human tissues, transcript isoform expression, and tissue-specific single-tissue eQTLs and sQTLs. Use when checking human tissue expression profiles or cis-regulatory variant effects. Skip for immunohistochemistry or pathology staining (use Human Protein Atlas).
license: MIT
---

# GTEx Portal REST API v2

Use the official Broad Institute GTEx Portal REST API v2 (`https://gtexportal.org/api/v2/`) to retrieve human normal-tissue gene expression (TPM) and cis-eQTL / sQTL regulatory associations.

## Upstream Attribution & Terms

- Official API docs: https://gtexportal.org/api/v2/docs
- Governed by GTEx Open Portal Terms (`BSD-3-Clause` portal code / open aggregate summary data).
- Skill licensed under MIT.

## Core Endpoints

1. **Resolve Gene Symbol to Versioned GENCODE ID**:
   - `GET https://gtexportal.org/api/v2/reference/gene?geneId=<SYMBOL>` (returns `gencodeId` such as `ENSG00000141510.16`, required by expression/eQTL endpoints).
2. **Median Gene Expression Across Tissues (TPM)**:
   - `GET https://gtexportal.org/api/v2/expression/medianGeneExpression?gencodeId=<GENCODE_ID>&datasetId=gtex_v8` (or `gtex_v10` when available).
3. **Single-Tissue eQTLs & sQTLs**:
   - `GET https://gtexportal.org/api/v2/association/singleTissueEqtl?gencodeId=<GENCODE_ID>&tissueSiteDetailId=<TISSUE>`
   - `GET https://gtexportal.org/api/v2/association/singleTissueSqtl?gencodeId=<GENCODE_ID>&tissueSiteDetailId=<TISSUE>`
4. **Tissue Metadata**:
   - `GET https://gtexportal.org/api/v2/dataset/tissueSiteDetail`

## Best Practices

- Always resolve the versioned `gencodeId` via `/reference/gene` first rather than passing an unversioned Ensembl ID.
- Report dataset version (`gtex_v8`/`gtex_v10`), median TPM, normalized effect size (NES), and p-value clearly.
