---
name: quickgo
description: Query the official EMBL-EBI QuickGO REST API for Gene Ontology (GO) definitions, ancestor/descendant ontology hierarchies, and gene-product GO annotations filtered by taxon and ECO/GO evidence codes. Use when resolving GO IDs, navigating ontology graphs, or auditing experimental vs electronic protein annotations. Skip for pathway reaction diagrams (use Reactome).
license: MIT
---

# QuickGO REST API (EMBL-EBI)

Use the official EMBL-EBI QuickGO REST API (`https://www.ebi.ac.uk/QuickGO/services/`) to search Gene Ontology (GO) terms, navigate ontology hierarchies, and audit protein GO annotations by evidence code.

## Upstream Attribution & Terms

- Official API docs: https://www.ebi.ac.uk/QuickGO/api/index.html
- QuickGO source is `Apache-2.0` and data follows EMBL-EBI Open Terms.
- Skill licensed under MIT.

## Core Endpoints

Always pass `-H "Accept: application/json"`.

1. **Search & Inspect GO Terms**:
   - `GET https://www.ebi.ac.uk/QuickGO/services/ontology/go/search?query=<keyword>&limit=15`
   - `GET https://www.ebi.ac.uk/QuickGO/services/ontology/go/terms/<GO:0006915>`
2. **Ontology Hierarchy (Ancestors / Descendants)**:
   - `GET https://www.ebi.ac.uk/QuickGO/services/ontology/go/terms/<GO_ID>/ancestors?relations=is_a,part_of`
   - `GET https://www.ebi.ac.uk/QuickGO/services/ontology/go/terms/<GO_ID>/descendants?relations=is_a,part_of`
3. **Protein GO Annotations**:
   - `GET https://www.ebi.ac.uk/QuickGO/services/annotation/search?geneProductId=<UNIPROT_ACC>&taxonId=9606&limit=50`
   - Filter experimental annotations with `goEvidence=EXP,IDA,IPI,IMP,IGI,IEP` when excluding electronic (`IEA`) inferences.

## Best Practices

- Always state GO aspect (`biological_process`, `molecular_function`, `cellular_component`), obsolete status, and evidence code (`IDA`/`IMP` vs `IEA`).
