Audit every material factual claim, quantitative metric, and citation in the target document or passage: $ARGUMENTS

1. Extract each non-trivial claim along with its stated number, scope, and cited source (or mark it as uncited).
2. Delegate verification to the `citation-auditor` subagent when available (or run the same structured claim-by-source audit directly):
   - Check whether the cited primary paper/source actually exists with matching authors, year, venue, and identifier (DOI / arXiv / PMID).
   - Compare the claim's exact scope and direction against what the source actually measured (population, sample size, metric definition, observational vs causal).
   - Flag secondary-citation chains, retracted/superseded preprints, and unsupported precision.
3. Return a structured claim-audit table (`Claim`, `Status: Supported / Partially Supported / Mismatch / Unverified`, `Evidence & Discrepancy`, `Suggested Revision`) without rewriting the user's file unless asked.
