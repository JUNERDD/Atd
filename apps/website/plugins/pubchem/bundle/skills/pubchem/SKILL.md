---
name: pubchem
description: Query NIH/NCBI PubChem via the official PUG-REST and PUG-View APIs for compound identifiers (CID, SMILES, InChIKey), physicochemical properties, bioassay summaries, and GHS hazard classifications. Use when looking up chemical properties, normalizing chemical identifiers, or checking lab safety classifications. Skip for offline molecular manipulation or local conformer generation.
license: MIT
---

# PubChem PUG-REST & PUG-View API

Use the official NIH/NCBI PubChem PUG-REST (`https://pubchem.ncbi.nlm.nih.gov/rest/pug/`) and PUG-View (`https://pubchem.ncbi.nlm.nih.gov/rest/pug_view/`) APIs to resolve chemical identifiers, inspect physicochemical properties, retrieve 3D SDF records, and check GHS safety classifications.

## Upstream Attribution & Data License

- Official documentation: https://pubchem.ncbi.nlm.nih.gov/docs/pug-rest
- PubChem database records are maintained by NIH/NCBI (Public Domain; linked external sources keep their respective notices).
- Skill licensed under MIT.

## Core Endpoints

1. **Resolve Name/SMILES/InChIKey to Properties**:
   - `GET https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/<name>/property/MolecularFormula,MolecularWeight,CanonicalSMILES,InChIKey,XLogP,TPSA,HBondDonorCount,HBondAcceptorCount/JSON`
   - Input namespaces: `name`, `cid`, `smiles` (prefer POST form `smiles=...` for complex SMILES containing `/` or `#`), `inchikey`.
2. **Synonyms & Cross-References**:
   - `GET https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/<cid>/synonyms/JSON`
3. **GHS Safety & Experimental Sections (PUG-View)**:
   - `GET https://pubchem.ncbi.nlm.nih.gov/rest/pug_view/data/compound/<cid>/JSON?heading=GHS+Classification`
4. **BioAssay Summary**:
   - `GET https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/<cid>/assaysummary/JSON`

## Rate-Limit Discipline

- Stay strictly under **5 requests/second** and 400 requests/minute; batch comma-separated CIDs in a single property request whenever querying multiple compounds.
