---
name: uniprot
description: Query UniProtKB (Swiss-Prot and TrEMBL) via the official UniProt REST API for canonical protein sequences, functional annotations, active sites, post-translational modifications, subcellular locations, and batch cross-database ID mapping. Use when inspecting protein biology or mapping gene/Ensembl/PDB/UniProt identifiers. Skip for 3D predicted coordinate downloads.
license: MIT
---

# UniProt Official REST API

Use the official UniProt Consortium REST API (`https://rest.uniprot.org/`) to retrieve curated Swiss-Prot / TrEMBL protein entries, FASTA sequences, functional features, and cross-database ID mappings.

## Upstream Attribution & Data License

- Official API documentation: https://www.uniprot.org/help/api
- UniProt data is licensed under `CC-BY-4.0` (preserve UniProt Consortium attribution).
- Skill licensed under MIT.

## Core Endpoints

1. **Direct Entry Lookup**:
   - JSON: `GET https://rest.uniprot.org/uniprotkb/<ACCESSION>.json` (e.g., `P04637` for human TP53)
   - FASTA: `GET https://rest.uniprot.org/uniprotkb/<ACCESSION>.fasta`
2. **Reviewed Swiss-Prot Search**:
   - `GET https://rest.uniprot.org/uniprotkb/search?query=gene_exact:<GENE>+AND+organism_id:9606+AND+reviewed:true&format=json&size=10`
   - Filter `fields=accession,id,protein_name,gene_names,organism_name,length,cc_function,cc_subcellular_location,ft_mod_res` for concise responses.
3. **Batch ID Mapping (`/idmapping/run`)**:
   - `POST https://rest.uniprot.org/idmapping/run` with form fields `from=Gene_Name&to=UniProtKB&taxId=9606&ids=TP53,EGFR,BRCA1`, then poll `/idmapping/status/<jobId>` and fetch `/idmapping/results/<jobId>`.

## Best Practices

- Prefer `reviewed:true` (Swiss-Prot) entries unless unreviewed TrEMBL sequences are explicitly needed.
- Always state accession, organism taxonomy ID, isoform/sequence length, and whether annotations are curated or computationally inferred.
