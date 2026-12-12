---
name: gnomad
description: Query the official Broad Institute gnomAD GraphQL API for population allele frequencies across genetic ancestry groups, homozygote counts, and gene loss-of-function constraint scores (LOEUF, pLI, missense Z). Use when filtering rare variants by population frequency or evaluating gene intolerance to LoF mutations. Skip for clinical pathogenicity assertions (use ClinVar).
license: MIT
---

# gnomAD Official GraphQL API

Use the official Broad Institute gnomAD GraphQL endpoint (`https://gnomad.broadinstitute.org/api`) to query human population allele frequencies, genetic ancestry breakdowns, and gene constraint metrics.

## Upstream Attribution & Data License

- Official portal & API: https://gnomad.broadinstitute.org/api
- gnomAD aggregate frequency and constraint data are released under `CC0-1.0` (Public Domain).
- Skill licensed under MIT.

## Core GraphQL Queries

Send `POST https://gnomad.broadinstitute.org/api` with `-H "Content-Type: application/json"`.

1. **Gene Constraint (LOEUF, pLI, Missense Z)**:
   ```graphql
   query GeneConstraint($geneSymbol: String!) {
     gene(gene_symbol: $geneSymbol, reference_genome: GRCh38) {
       gene_id
       symbol
       canonical_transcript_id
       gnomad_constraint {
         pLI
         oe_lof
         oe_lof_upper
         lof_z
         mis_z
         exp_lof
         obs_lof
       }
     }
   }
   ```
2. **Variant Allele Frequency (gnomAD v4)**:
   ```graphql
   query VariantAF($variantId: String!) {
     variant(variantId: $variantId, dataset: gnomad_r4) {
       variant_id
       rsids
       exome {
         ac
         an
         homozygote_count
         populations {
           id
           ac
           an
         }
       }
       genome {
         ac
         an
         homozygote_count
         populations {
           id
           ac
           an
         }
       }
     }
   }
   ```
   - Variant ID format: `<chrom>-<pos>-<ref>-<alt>` (e.g., `1-55051215-G-A` on GRCh38 for `gnomad_r4`; use `gnomad_r2_1` only for GRCh37).

## Best Practices

- Always state dataset release (`gnomad_r4` on GRCh38 vs `gnomad_r2_1` on GRCh37), both exome and genome AC/AN when available, and report `oe_lof_upper` (LOEUF) alongside `pLI`.
- Avoid bulk scraping; keep queries concise and targeted.
