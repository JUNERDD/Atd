---
name: arxiv
description: Search and retrieve arXiv preprints in physics, mathematics, computer science, quantitative biology, statistics, and electrical engineering using the official arXiv Atom API. Use when discovering recent preprints, filtering by arXiv subject categories or authors, or formatting BibTeX citations. Skip when peer-reviewed clinical or biomedical PubMed indexing is required.
license: MIT
---

# arXiv Official API

Use the official Cornell University / arXiv.org Atom query endpoint (`https://export.arxiv.org/api/query`) to search preprints, inspect abstracts and category tags, and generate clean BibTeX citations.

## Upstream Attribution & Licensing

- Official API manual: https://info.arxiv.org/help/api/index.html
- arXiv metadata is available under `CC0-1.0`; individual paper full texts remain governed by each author's selected arXiv license.
- Skill licensed under MIT.

## Query Construction

- Endpoint: `GET https://export.arxiv.org/api/query?search_query=<expr>&start=0&max_results=10&sortBy=submittedDate&sortOrder=descending`
- Field prefixes:
  - `ti:` title, `au:` author, `abs:` abstract, `cat:` subject category (e.g., `cat:cs.LG`, `cat:quant-ph`, `cat:q-bio.BM`), `all:` all fields.
  - Boolean operators: `AND`, `OR`, `ANDNOT` (URL-encoded).
- Direct ID lookup: `id_list=2501.01234,2412.09876` (fetches exact metadata and versioned URLs).

## Rate-Limit Discipline

- Follow official arXiv Terms of Use strictly: send **no more than 1 request every 3 seconds**, single connection at a time, and identify requests with a descriptive `User-Agent`.
- Prefer narrow category and date queries over broad paging.
- Always report the arXiv identifier (with version when relevant), submission date, primary category, and canonical `https://arxiv.org/abs/<id>` link.
