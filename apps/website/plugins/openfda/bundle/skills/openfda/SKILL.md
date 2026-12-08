---
name: openfda
description: Query U.S. FDA openFDA public REST endpoints for drug adverse events (FAERS), Structured Product Labeling (SPL), drug/device enforcement recalls, and 510(k)/PMA device records. Use when investigating pharmacovigilance signals, boxed warnings, official FDA prescribing labels, or regulatory recall histories. Skip for clinical trial registry protocols.
license: MIT
---

# openFDA Public REST API

Use the official U.S. Food and Drug Administration openFDA API (`https://api.fda.gov/`) to inspect drug adverse event reports (FAERS), prescribing information labels, enforcement recalls, and medical device clearances.

## Upstream Attribution & Data License

- Official API documentation: https://open.fda.gov/apis/
- Data is dedicated under `CC0-1.0` (Public Domain).
- Skill licensed under MIT.

## Core Endpoints

1. **Drug Adverse Events (FAERS)**:
   - `GET https://api.fda.gov/drug/event.json?search=patient.drug.medicinalproduct:"<DRUG>"&count=patient.reaction.reactionmeddrapt.exact&limit=10`
2. **Drug Labeling (SPL)**:
   - `GET https://api.fda.gov/drug/label.json?search=openfda.generic_name:"<drug>"&limit=3`
   - Key fields: `boxed_warning`, `indications_and_usage`, `contraindications`, `adverse_reactions`, `drug_interactions`.
3. **Drug & Device Enforcement Recalls**:
   - `GET https://api.fda.gov/drug/enforcement.json?search=<query>&limit=10`
   - `GET https://api.fda.gov/device/recall.json?search=<query>&limit=10`
4. **Medical Devices (510(k) / PMA)**:
   - `GET https://api.fda.gov/device/510k.json?search=<query>&limit=10`

## Rate Limits & Caveats

- Unauthenticated quota is 1,000 requests/day (240/min); if the user has `OPENFDA_API_KEY` configured locally, pass `api_key=$OPENFDA_API_KEY` for 120,000 requests/day.
- Always include the standard FDA caveat when summarizing FAERS counts: spontaneous adverse event reports do not establish causality or true incidence rates.
