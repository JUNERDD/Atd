---
name: chembl
description: Query the live EMBL-EBI ChEMBL REST API for drug-like small molecules, target bioactivities (IC50, Ki, Kd, EC50), mechanisms of action, clinical candidate phases, and substructure or similarity search. Use when investigating SAR, target selectivity, or approved drug mechanisms. Skip when offline local cheminformatics calculations are needed.
license: MIT
---

# ChEMBL REST API (Live Query Only)

Use the official EMBL-EBI ChEMBL REST API (`https://www.ebi.ac.uk/chembl/api/data/`) to query bioactivity measurements, drug targets, mechanisms of action, clinical indications, and chemical similarity/substructure hits.

## Upstream Attribution & Data License

- Official documentation: https://chembl.gitbook.io/chembl-interface-documentation/web-services
- ChEMBL data is licensed by EMBL-EBI under `CC-BY-SA-3.0`. This skill performs live API queries only and embeds no ChEMBL database dumps; always preserve EMBL-EBI ChEMBL attribution when presenting retrieved records.
- Skill licensed under MIT.

## Core Endpoints

Always append `?format=json` (or `-H "Accept: application/json"`).

1. **Molecule Lookup & Search**:
   - `GET https://www.ebi.ac.uk/chembl/api/data/molecule/search.json?q=<name>&limit=10`
   - `GET https://www.ebi.ac.uk/chembl/api/data/molecule/<CHEMBL_ID>.json`
2. **Target Lookup**:
   - `GET https://www.ebi.ac.uk/chembl/api/data/target/search.json?q=<gene_or_protein>&limit=10`
3. **Bioactivity Queries (`/activity.json`)**:
   - `GET https://www.ebi.ac.uk/chembl/api/data/activity.json?target_chembl_id=<tid>&standard_type=IC50&standard_units=nM&limit=20`
   - Filter by `pchembl_value__isnull=false` for normalized potency comparisons.
4. **Mechanisms & Indications**:
   - `GET https://www.ebi.ac.uk/chembl/api/data/mechanism.json?molecule_chembl_id=<mid>`
   - `GET https://www.ebi.ac.uk/chembl/api/data/drug_indication.json?molecule_chembl_id=<mid>`
5. **Similarity & Substructure Search**:
   - `GET https://www.ebi.ac.uk/chembl/api/data/similarity/<url_encoded_smiles>/<threshold_70_to_100>.json`
   - `GET https://www.ebi.ac.uk/chembl/api/data/substructure/<url_encoded_smiles>.json`

## Best Practices

- Always report `molecule_chembl_id`, `target_chembl_id`, `standard_type`, `standard_value`, `standard_units`, and `assay_type` (e.g., `B` binding vs `F` functional) rather than pooling incompatible assays.
