---
name: orcid
description: Search and read public researcher profiles, disambiguated ORCID iDs, affiliations, education histories, and works lists via the official ORCID Public API v3.0. Use when resolving author name ambiguity or verifying a researcher’s public academic record. Skip for private or member-only ORCID data.
license: MIT
---

# ORCID Public API v3.0

Use the official ORCID Public API (`https://pub.orcid.org/v3.0/`) to disambiguate researchers by ORCID iD and retrieve public employment, education, funding, and works metadata.

## Upstream Attribution & Data License

- Official documentation: https://info.orcid.org/documentation/features/public-api/
- Public ORCID profile data is dedicated under `CC0-1.0` (Public Domain).
- Skill licensed under MIT.

## Core Endpoints

Always send `-H "Accept: application/json"`.

1. **Search Researchers**:
   - `GET https://pub.orcid.org/v3.0/expanded-search/?q=family-name:<last>+AND+given-names:<first>+AND+affiliation-org-name:<org>&rows=10`
2. **Full Public Record**:
   - `GET https://pub.orcid.org/v3.0/<0000-0000-0000-0000>/record`
3. **Scoped Sections** (faster and cleaner):
   - `/person` (names, biography, external identifiers, keywords)
   - `/employments` & `/educations`
   - `/works` (grouped publications with external DOIs/PMIDs)
   - `/fundings`

## Best Practices

- Validate ORCID iD format (`XXXX-XXXX-XXXX-XXX[0-9X]`) before requesting a record.
- Distinguish between multiple researchers sharing a name using institution, department, and known DOIs before attributing works.
