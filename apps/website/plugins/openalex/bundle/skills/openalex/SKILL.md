---
name: openalex
description: Query the OpenAlex scholarly knowledge graph for works, authors, institutions, venues, topics, citation counts, and bibliometric aggregations via official REST APIs. Use when analyzing citation networks, institutional research output, co-authorship profiles, or cross-disciplinary publication trends. Skip when full-text peer-reviewed passages are required.
license: MIT
---

# OpenAlex Scholarly Knowledge Graph API

Use the official OpenAlex REST API (`https://api.openalex.org`) maintained by OurResearch to search and analyze works, authors, sources, institutions, topics, publishers, and funders.

## Upstream Attribution & Data License

- Official documentation: https://docs.openalex.org/
- OpenAlex data is released under `CC0-1.0` (Public Domain).
- Skill pattern informed by MIT-licensed `K-Dense-AI/scientific-agent-skills`; skill licensed under MIT.

## Core Entities & Patterns

- Endpoints: `/works`, `/authors`, `/sources`, `/institutions`, `/topics`, `/funders`.
- Direct ID lookup: `GET https://api.openalex.org/works/https://doi.org/<doi>` or `/works/W<id>`.
- Filtered search:
  `GET https://api.openalex.org/works?search=<query>&filter=publication_year:2023-2026,is_oa:true&sort=cited_by_count:desc&per-page=25`
- Built-in analytics with `group_by`:
  `GET https://api.openalex.org/works?filter=primary_topic.id:<topic_id>&group_by=publication_year`
- Use `select=id,doi,title,publication_year,cited_by_count,authorships` to keep responses compact.
- Reconstruct abstracts from `abstract_inverted_index` when needed.

## Polite Pool & Quotas

- Append `mailto=<email>` (or an optional free `api_key`) for reliable polite-pool performance.
- Cite OpenAlex IDs and DOIs when presenting citation counts or institutional aggregations.
