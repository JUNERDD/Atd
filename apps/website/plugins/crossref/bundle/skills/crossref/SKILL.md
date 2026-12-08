---
name: crossref
description: Resolve DOIs, verify bibliographic citations, check retraction or update notices, and search the Open Funder Registry using the official Crossref REST API. Use when authenticating references, fixing broken citations, or retrieving canonical publisher metadata. Skip when searching abstracts or full text.
license: MIT
---

# Crossref REST API

Use the official Crossref REST API (`https://api.crossref.org`) to resolve DOIs, verify bibliographic metadata, validate reference lists, and query the Open Funder Registry.

## Upstream Attribution & License

- Official documentation: https://www.crossref.org/documentation/retrieve-metadata/rest-api/
- Crossref documentation and open bibliographic metadata are available under `CC-BY-4.0`.
- Skill licensed under MIT.

## Core Endpoints

1. **Direct DOI Resolution**:
   - `GET https://api.crossref.org/works/<url_encoded_doi>`
   - Returns authoritative title, authors, container-title, volume/issue/page, published dates, license URLs, and `update-to` / Crossmark links.
2. **Bibliographic Matching & Verification**:
   - `GET https://api.crossref.org/works?query.bibliographic=<citation_text>&rows=5&select=DOI,title,author,issued,container-title`
   - Always verify title, first author, and year before confirming a citation match; flag hallucinated or mismatched DOIs explicitly.
3. **Funder Registry Lookup**:
   - `GET https://api.crossref.org/funders?query=<agency_name>&rows=5`
   - `GET https://api.crossref.org/funders/<funder_id>/works?rows=10`

## Polite Pool Best Practices

- Include `mailto=<email>` in query parameters or a `User-Agent: Atd/1.0 (mailto:...)` header to enter Crossref's free Polite Pool.
- Never guess or fabricate DOIs; always verify them against `/works/<doi>` before citing.
