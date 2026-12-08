---
name: biorxiv-medrxiv
description: Fetch biology and health-science preprint metadata, version histories, and published-journal DOI mappings from the official Cold Spring Harbor Laboratory bioRxiv and medRxiv API. Use when checking recent life-science or clinical preprints by date window or DOI, or verifying whether a preprint has been published in a peer-reviewed journal. Skip for physics or CS preprints.
license: MIT
---

# bioRxiv & medRxiv Official API

Use the official Cold Spring Harbor Laboratory API (`https://api.biorxiv.org/`) to retrieve bioRxiv and medRxiv preprint metadata, version records, and published-article mappings.

## Upstream Attribution & Terms

- Official API: https://api.biorxiv.org/
- Usage is governed by bioRxiv / medRxiv API Terms; skill licensed under MIT.

## Core Endpoints

1. **Preprints by Date Interval**:
   - `GET https://api.biorxiv.org/details/{server}/{start_date}/{end_date}/{cursor}/json`
   - `{server}` is `biorxiv` or `medrxiv`; dates use `YYYY-MM-DD`; `cursor` advances in steps of 100.
   - Optional category filter: append `?category=<subject_with_underscores>` (e.g., `?category=bioinformatics`).
2. **Lookup by DOI**:
   - `GET https://api.biorxiv.org/details/{server}/{doi}/na/json`
3. **Published Journal Mapping**:
   - `GET https://api.biorxiv.org/pubs/{server}/{start_date}/{end_date}/{cursor}/json`
   - `GET https://api.biorxiv.org/pubs/{server}/{doi}/na/json`
   - Returns both `biorxiv_doi` and `published_doi` / `published_journal`.

## Best Practices

- Keep date windows tight (e.g., 7–30 days) when scanning by category to avoid unnecessary pagination.
- Always note that bioRxiv/medRxiv preprints have not yet undergone peer review unless a corresponding `published_doi` is verified.
