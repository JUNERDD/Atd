---
name: reactome
description: Query the official Reactome Content Service and Analysis Service REST APIs for peer-reviewed human and model-organism signaling and metabolic pathways, reaction hierarchies, participating complexes, and pathway over-representation analysis. Use when tracing mechanistic pathways or running pathway enrichment on a gene list. Skip for protein-protein interaction graphs (use STRING).
license: MIT
---

# Reactome Content & Analysis Service API

Use the official Reactome Content Service (`https://reactome.org/ContentService/`) and Analysis Service (`https://reactome.org/AnalysisService/`) to explore curated biological pathways, molecular reactions, and gene-list pathway enrichment.

## Upstream Attribution & Data License

- Official documentation: https://reactome.org/ContentService/
- Reactome pathway data is licensed under `CC-BY-4.0` (credit Reactome Consortium).
- Skill licensed under MIT.

## Core Endpoints

1. **Search Pathways & Reactions**:
   - `GET https://reactome.org/ContentService/search/query?query=<term>&species=Homo%20sapiens&types=Pathway`
2. **Pathways for a Protein / Gene**:
   - `GET https://reactome.org/ContentService/data/mapping/UniProt/<ACCESSION>/pathways?species=9606`
3. **Pathway Hierarchy & Contained Events**:
   - `GET https://reactome.org/ContentService/data/query/<R-HSA-ID>`
   - `GET https://reactome.org/ContentService/data/pathway/<R-HSA-ID>/containedEvents`
   - `GET https://reactome.org/ContentService/data/event/<R-HSA-ID>/ancestors`
4. **Gene-List Pathway Over-Representation Analysis**:
   - `POST https://reactome.org/AnalysisService/identifiers/projection?pageSize=15&page=1` with `-H "Content-Type: text/plain"` and newline-separated gene symbols or UniProt accessions.

## Best Practices

- Always report stable identifiers (`R-HSA-...`), pathway names, FDR-adjusted p-values, and entities found/total ratios when summarizing enrichment.
