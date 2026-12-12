---
name: elasticsearch-esql-search
description: 'Write ES|QL queries, design mappings and ingest pipelines, optimize search relevance and query latency, reindex safely, and check cluster health and anomalies.'
license: Apache-2.0
source: https://github.com/elastic/agent-skills
---

# Elasticsearch ES|QL, Index Design & Search

Covers Elasticsearch core engineering: ES|QL analytics, index mapping design, ingest pipelines, query optimization, search relevance, safe reindexing, cluster health, and anomaly detection.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/elasticsearch-anomaly-detection.md`](references/elasticsearch-anomaly-detection.md) — Create and manage Elastic ML anomaly detection jobs via the API. Use when setting up jobs on an index or data stream, configuring jobs and datafeeds, or... _(+1 supporting files)_
- [`references/elasticsearch-anomaly-detection-explainer.md`](references/elasticsearch-anomaly-detection-explainer.md) — Explain Elasticsearch ML anomaly detection scores, model behavior, and result interpretation. Use when the user asks why a score is high or low, how the... _(+1 supporting files)_
- [`references/elasticsearch-cluster-health.md`](references/elasticsearch-cluster-health.md) — Diagnose a non-green Elasticsearch cluster and surface the single most likely cause with remediation. Use when an operator reports yellow or red status,...
- [`references/elasticsearch-esql.md`](references/elasticsearch-esql.md) — Execute ES|QL (Elasticsearch Query Language) queries, use when the user wants to query Elasticsearch data, analyze logs, aggregate metrics, explore data, or... _(+10 supporting files)_
- [`references/elasticsearch-index-design.md`](references/elasticsearch-index-design.md) — Design and review Elasticsearch index mappings for stated access patterns: correct field types, text+keyword multi-fields, doc_values tuning,... _(+3 supporting files)_
- [`references/elasticsearch-ingest.md`](references/elasticsearch-ingest.md) — Load local CSV, JSON array, and NDJSON files into Elasticsearch indices with the bulk API through the `elastic` CLI, creating an explicit mapping first when...
- [`references/elasticsearch-onboarding.md`](references/elasticsearch-onboarding.md) — Help developers new to Elasticsearch get from zero to a working search experience. Guide them through understanding their intent, mapping their data, and... _(+9 supporting files)_
- [`references/elasticsearch-query-optimization.md`](references/elasticsearch-query-optimization.md) — Diagnose slow Elasticsearch Query DSL searches and propose measured fixes. Use when a search is slow, profile output shows an expensive clause, exact-match... _(+1 supporting files)_
- [`references/elasticsearch-reindex.md`](references/elasticsearch-reindex.md) — Guide Elasticsearch reindex for performance: local and remote, slicing, throttling, task API. Use when copying or migrating indices, changing mappings, or... _(+4 supporting files)_
- [`references/elasticsearch-search-relevance.md`](references/elasticsearch-search-relevance.md) — Improve Elasticsearch search relevance for content and catalog indices: pin or promote results with query rules (correct rule type, criteria, and rule-query... _(+2 supporting files)_
