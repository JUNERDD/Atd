---
name: encode
description: Query the official ENCODE Portal REST API for functional genomics experiments (ChIP-seq, ATAC-seq, DNase-seq, RNA-seq, Hi-C), biosample metadata, quality audits, file download links, and candidate cis-regulatory element (cCRE) annotations. Use when locating epigenomic datasets or regulatory element evidence in specific cell types or tissues. Skip for population genetics or TF motif matrices (use JASPAR).
license: MIT
---

# ENCODE Portal & cCREs REST API

Use the official ENCODE Consortium REST API (`https://www.encodeproject.org/`) to search functional genomics assays, inspect quality audits, retrieve processed file URLs (bigWig/BED), and locate candidate cis-regulatory element (cCRE) annotations.

## Upstream Attribution & Data Policy

- Official REST API docs: https://www.encodeproject.org/help/rest-api/
- ENCODE datasets follow the ENCODE Open Data Policy (credit ENCODE Consortium and submitting labs via experiment accession).
- Skill licensed under MIT.

## Core Endpoints

Always pass `-H "Accept: application/json"` (or `format=json`).

1. **Search Functional Genomics Experiments**:
   - `GET https://www.encodeproject.org/search/?type=Experiment&status=released&assay_title=Histone+ChIP-seq&biosample_ontology.term_name=K562&target.label=H3K27ac&format=json&limit=15`
   - Also filter by `assay_title=ATAC-seq`, `assay_title=TF+ChIP-seq`, `assembly=GRCh38`.
2. **Inspect Experiment & Audit Flags**:
   - `GET https://www.encodeproject.org/experiments/<ENCSR_ID>/?format=json`
   - Check `audit.ERROR`, `audit.NOT_COMPLIANT`, and `audit.WARNING` before recommending a dataset; prefer replicated peak calls (`IDR thresholded peaks` or `replicated peaks`).
3. **cCREs & SCREEN Annotations**:
   - Search ENCODE `Annotation` objects (`type=Annotation&annotation_type=candidate+Cis-Regulatory+Elements`) for GRCh38 cCRE BED/bigBed files by biosample.

## Best Practices

- Always report the experiment accession (`ENCSR...`), file accession (`ENCFF...`), assembly (`GRCh38`), biosample term, and any ENCODE audit warnings.
