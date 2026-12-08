---
name: semantic-scholar
description: Query the Allen Institute for AI (AI2) Semantic Scholar Academic Graph and Recommendations APIs for papers, citation contexts, citation intents, TLDR summaries, and influential citations. Use when evaluating how papers cite one another, retrieving concise TLDR digests, or finding related literature recommendations. Skip when full-text XML or biomedical MeSH queries are required.
license: MIT
---

# Semantic Scholar Academic Graph API

Use the official Allen Institute for AI (AI2) Semantic Scholar API (`https://api.semanticscholar.org/graph/v1/` and `https://api.semanticscholar.org/recommendations/v1/`) to search literature, inspect citation contexts and intents, retrieve TLDR summaries, and fetch related paper recommendations.

## Upstream Attribution & Terms

- Official API docs: https://api.semanticscholar.org/api-docs/
- Usage follows the Semantic Scholar API License Agreement (requires attribution to Semantic Scholar / Allen Institute for AI).
- Skill licensed under MIT.

## Core Endpoints

1. **Paper Search**:
   - `GET https://api.semanticscholar.org/graph/v1/paper/search?query=<q>&limit=10&fields=title,year,authors,citationCount,influentialCitationCount,tldr,externalIds`
2. **Paper Lookup (DOI, arXiv, PMID, CorpusID)**:
   - `GET https://api.semanticscholar.org/graph/v1/paper/DOI:<doi>?fields=title,abstract,tldr,citationCount,references.title,citations.title`
   - Supported ID prefixes: `DOI:`, `ARXIV:`, `PMID:`, `PMCID:`, `CorpusId:`.
3. **Citation Contexts & Intent**:
   - `GET https://api.semanticscholar.org/graph/v1/paper/<paper_id>/citations?fields=contexts,intents,isInfluential,citingPaper.title,citingPaper.year&limit=20`
4. **Related Paper Recommendations**:
   - `GET https://api.semanticscholar.org/recommendations/v1/papers/forpaper/<paper_id>?limit=10&fields=title,year,citationCount,tldr`

## Rate Limits & Attribution

- Public unauthenticated access shares a tight rate limit and may return HTTP 429; if the user has `SEMANTIC_SCHOLAR_API_KEY` configured locally, pass `-H "x-api-key: $SEMANTIC_SCHOLAR_API_KEY"`.
- Always specify minimal `fields=` lists and attribute Semantic Scholar (AI2) when reporting TLDRs or citation intent classifications.
