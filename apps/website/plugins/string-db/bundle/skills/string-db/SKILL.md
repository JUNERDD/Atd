---
name: string-db
description: Query the official STRING REST API (SIB / CPR / EMBL) to build protein-protein interaction (PPI) networks, inspect physical vs functional evidence channels, and run GO/KEGG/Reactome/Pfam functional enrichment analyses. Use when analyzing protein interaction neighborhoods or gene-set enrichment. Skip for curated biochemical reaction steps (use Reactome).
license: MIT
---

# STRING Protein-Protein Interaction API

Use the official STRING REST API (`https://string-db.org/api/`) to resolve protein identifiers, retrieve interaction networks, inspect evidence channels, and compute functional enrichment.

## Upstream Attribution & Data License

- Official API documentation: https://string-db.org/help/api/
- STRING data is licensed under `CC-BY-4.0` (credit STRING Consortium: SIB, CPR, EMBL).
- Skill licensed under MIT.

## Core Endpoints

Always pass `caller_identity=atd` and `species=<NCBI_taxon_id>` (e.g., `9606` for human).

1. **Resolve Protein Identifiers**:
   - `POST https://string-db.org/api/json/get_string_ids` with `identifiers=TP53%0dMDM2%0dCDKN1A&species=9606&caller_identity=atd`
2. **Interaction Network & Partners**:
   - `POST https://string-db.org/api/json/network` (interactions among submitted proteins; set `required_score=700` for high confidence, `network_type=physical` for physical complexes).
   - `POST https://string-db.org/api/json/interaction_partners` (top interactors for one or more seed proteins; include `limit=10`).
3. **Functional Enrichment (GO, KEGG, Reactome, Pfam, InterPro)**:
   - `POST https://string-db.org/api/json/enrichment` with `identifiers=...&species=9606&caller_identity=atd`.
4. **PPI Enrichment P-value**:
   - `POST https://string-db.org/api/json/ppi_enrichment` (tests whether a gene list has more interactions than expected by chance).

## Best Practices

- Distinguish `score` (combined) from individual channels (`escore` experimental, `dscore` curated database, `tscore` text-mining) and note when an edge relies solely on text-mining.
