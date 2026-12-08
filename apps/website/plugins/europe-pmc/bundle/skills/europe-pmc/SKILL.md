---
name: europe-pmc
description: Search EMBL-EBI Europe PMC for biomedical abstracts, open-access full-text XML, preprints, grant links, citations, and text-mined biological entity annotations. Use when full-text life-science search, grant attribution, or text-mined gene/disease/chemical annotations are needed beyond PubMed abstracts. Skip for non-life-science disciplines.
license: MIT
---

# Europe PMC REST Web Services

Use the official EMBL-EBI Europe PMC REST API (`https://www.ebi.ac.uk/europepmc/webservices/rest/`) to search abstracts, open-access full text, preprints, citations, and text-mined biological annotations.

## Upstream Attribution & Data Terms

- Official documentation: https://europepmc.org/RestfulWebService
- Open metadata and open-access full-text subset provided by EMBL-EBI; individual full-text articles remain subject to their respective open licenses.
- Skill licensed under MIT.

## Core Endpoints

1. **Search (`/search`)**:
   - `GET https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=<expr>&resultType=core&format=json&pageSize=25`
   - Useful query filters: `OPEN_ACCESS:y`, `SRC:PPR` (preprints), `HAS_FT:y`, `PUB_YEAR:[2023 TO 2026]`, `GRANT_AGENCY:"Wellcome"`.
   - Use `cursorMark` pagination for deep sweeps.
2. **Open-Access Full-Text XML (`/{id}/fullTextXML`)**:
   - `GET https://www.ebi.ac.uk/europepmc/webservices/rest/<PMCID>/fullTextXML`
3. **Citations & References**:
   - `GET https://www.ebi.ac.uk/europepmc/webservices/rest/<source>/<id>/citations?format=json&pageSize=25`
   - `GET https://www.ebi.ac.uk/europepmc/webservices/rest/<source>/<id>/references?format=json&pageSize=25`
4. **Text-Mined Annotations API**:
   - `GET https://www.ebi.ac.uk/europepmc/annotations_api/annotationsByArticleIds?articleIds=PMC:<id>&format=JSON`
   - Extracts gene/protein, disease, chemical, organism, and accession annotations with exact sentences.

## Best Practices

- Prefer `resultType=core` when abstracts, MeSH, grants, or full-text URLs are needed, and `resultType=lite` for fast title/citation scans.
- Always report PMID/PMCID/DOI and verify whether a record is a preprint (`SRC:PPR`) vs peer-reviewed article.
