---
name: pubmed-ncbi
description: Query PubMed, PubMed Central (PMC), MeSH, Gene, and Nucleotide records through official NIH/NLM NCBI E-utilities REST endpoints. Use when conducting biomedical literature searches, building MeSH-structured systematic review queries, retrieving abstracts or PMIDs, or cross-linking NCBI records. Skip when non-biomedical preprints or general web search are requested.
license: MIT
---

# PubMed & NCBI E-utilities

Use the official NIH/NLM Entrez E-utilities REST API (`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/`) to search biomedical literature, inspect abstracts, resolve MeSH headings, and link across NCBI databases.

## Upstream Attribution & Data Terms

- Official API documentation: https://www.ncbi.nlm.nih.gov/books/NBK25501/
- Data terms: NCBI public domain metadata and records (individual full-text articles retain publisher licenses).
- Skill pattern inspired by the MIT-licensed `K-Dense-AI/scientific-agent-skills` community conventions; skill authored under MIT license.

## Core Endpoints

1. **Search (`esearch.fcgi`)**: Query a database and return matching UIDs (e.g., PMIDs).
   - `GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=<query>&retmode=json&retmax=20`
   - Prefer MeSH field tags (`[MeSH Terms]`, `[Title/Abstract]`, `[Publication Type]`, `[dp]` date ranges) for reproducible systematic queries.
   - Use `usehistory=y` when retrieving large result sets to obtain `WebEnv` and `query_key`.
2. **Summaries (`esummary.fcgi`)**: Fetch lightweight bibliographic metadata (title, authors, journal, pubdate, DOI) in JSON.
   - `GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=<comma_separated_pmids>&retmode=json`
3. **Full Records & Abstracts (`efetch.fcgi`)**: Retrieve structured XML abstracts or sequence records.
   - `GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=<pmids>&retmode=xml`
4. **Cross-Links (`elink.fcgi`)**: Find citing articles, related PubMed citations, or linked Gene/PMC records.
   - `GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/elink.fcgi?dbfrom=pubmed&db=pmc&id=<pmid>&retmode=json`

## Rate Limits & Best Practices

- Unauthenticated requests are limited to **3 requests/second**; if the user has `NCBI_API_KEY` configured locally, append `api_key=$NCBI_API_KEY` for up to **10 requests/second**.
- Include `tool=atd` and a contact email parameter when running multi-step batch queries.
- Always report PMIDs and DOIs alongside summarized findings, and distinguish abstract-only evidence from open-access PMC full text.
