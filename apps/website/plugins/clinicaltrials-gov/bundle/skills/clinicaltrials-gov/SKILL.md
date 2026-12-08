---
name: clinicaltrials-gov
description: Search and inspect registered clinical studies on ClinicalTrials.gov via the official NIH/NLM REST API v2. Use when filtering clinical trials by condition, intervention, phase, recruitment status, sponsor, eligibility criteria, or posted outcome measures. Skip for non-clinical preclinical bench studies or post-market FDA adverse event queries.
license: MIT
---

# ClinicalTrials.gov REST API v2

Use the official NIH/NLM ClinicalTrials.gov API v2 (`https://clinicaltrials.gov/api/v2/`) to search clinical studies, inspect protocols, compare eligibility criteria, and extract posted outcome results.

## Upstream Attribution & Terms

- Official API documentation: https://clinicaltrials.gov/data-api/api
- Hosted under NLM Open Terms (sponsor-submitted study texts remain subject to their original terms).
- Skill licensed under MIT.

## Core Endpoints

1. **Search Studies**:
   - `GET https://clinicaltrials.gov/api/v2/studies?query.cond=<condition>&query.intr=<intervention>&filter.overallStatus=RECRUITING|ACTIVE_NOT_RECRUITING&pageSize=20`
   - Useful parameters:
     - `query.cond`, `query.intr`, `query.term`, `query.spons`, `query.locn`
     - `filter.overallStatus` (`RECRUITING`, `COMPLETED`, `TERMINATED`, etc.)
     - `filter.advanced=AREA[Phase]PHASE3`
     - `fields=NCTId,BriefTitle,OverallStatus,Phase,Condition,InterventionName,PrimaryOutcomeMeasure`
     - `countTotal=true` and `pageToken` for pagination.
2. **Single Study Detail**:
   - `GET https://clinicaltrials.gov/api/v2/studies/<NCTId>`
   - Key JSON sections: `protocolSection.identificationModule`, `statusModule`, `designModule`, `armsInterventionsModule`, `outcomesModule`, `eligibilityModule`, and `resultsSection` (when `hasResults: true`).

## Best Practices

- Always cite the `NCTId`, overall status, phase, enrollment count, and last update posted date.
- Distinguish trial registry protocol plans from posted clinical results (`hasResults`) and peer-reviewed publications.
