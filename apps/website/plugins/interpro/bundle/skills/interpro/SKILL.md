---
name: interpro
description: Query the official EMBL-EBI InterPro REST API for protein families, conserved domains, repeats, active sites, and integrated member-database signatures (Pfam, SMART, PROSITE, CDD, PANTHER). Use when mapping domain architecture along a protein sequence or inspecting a Pfam/InterPro entry. Skip for 3D structure coordinates.
license: MIT
---

# InterPro REST API (EMBL-EBI)

Use the official EMBL-EBI InterPro REST API (`https://www.ebi.ac.uk/interpro/api/`) to inspect protein domain architectures, family memberships, functional sites, and integrated Pfam/SMART/PROSITE/CDD signatures.

## Upstream Attribution & Data License

- Official documentation: https://interpro-documentation.readthedocs.io/
- InterPro data is dedicated under `CC0-1.0` (Public Domain).
- Skill licensed under MIT.

## Core Endpoints

Always send `-H "Accept: application/json"`.

1. **All Domains & Families for a UniProt Protein**:
   - `GET https://www.ebi.ac.uk/interpro/api/entry/interpro/protein/uniprot/<ACCESSION>/`
   - For Pfam-specific hits: `GET https://www.ebi.ac.uk/interpro/api/entry/pfam/protein/uniprot/<ACCESSION>/`
2. **Inspect an InterPro or Member Entry**:
   - `GET https://www.ebi.ac.uk/interpro/api/entry/interpro/<IPR_ID>/` (e.g., `IPR000719` Protein kinase domain)
   - `GET https://www.ebi.ac.uk/interpro/api/entry/pfam/<PF_ID>/`
3. **Proteins Sharing a Domain (Filtered by Taxon)**:
   - `GET https://www.ebi.ac.uk/interpro/api/protein/reviewed/entry/interpro/<IPR_ID>/taxonomy/uniprot/9606/?page_size=20`

## Best Practices

- Extract exact `start`..`end` residue intervals from `proteins[0].entry_protein_locations[].fragments` to present clean linear domain architectures.
- Distinguish `domain`, `family`, `homologous_superfamily`, `active_site`, and `binding_site` entry types.
