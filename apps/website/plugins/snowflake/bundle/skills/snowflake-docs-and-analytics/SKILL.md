---
name: snowflake-docs-and-analytics
description: 'Search official Snowflake documentation, explain KPI changes via FactorPrism attribution, implement stored-procedure error logging, and build Streamlit chat apps.'
license: Apache-2.0
source: https://github.com/Snowflake-Labs/coco-skills
---

# Snowflake Docs, Root-Cause Attribution & Apps

Combines Snowflake documentation lookup, KPI root-cause attribution (FactorPrism), Scripting error handling, Streamlit chat integration, Quickstarts, and release tracking.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/snowflake-docs.md`](references/snowflake-docs.md) — Use for **ALL** Snowflake documentation lookups: feature questions, SQL syntax, best practices, how-to guides, configuration, and troubleshooting. This is...
- [`references/factorprism-explain-change.md`](references/factorprism-explain-change.md) — Use when FactorPrism (Snowflake Native App) is already installed in the account and the user asks why revenue, margin, cost, churn, units, or another... _(+1 supporting files)_
- [`references/error-handler.md`](references/error-handler.md) — Set up and use a common error-logging framework for Snowflake Scripting stored procedures (BATCH_ERROR_LOG table + SNOW_ERROR_CAPTURE procedure). Use when:...
- [`references/streamlit-add-chat-page.md`](references/streamlit-add-chat-page.md) — Build a natural-language chat page for a Streamlit-in-Snowflake (SiS) app, in either of two flavors depending on the data: * STRUCTURED data (tables,... _(+5 supporting files)_
- [`references/quickstart-guide.md`](references/quickstart-guide.md) — Use when a user pastes a Snowflake Quickstart URL or asks to learn/walk through a Quickstart. Fetches the source content from GitHub, parses it into stages,... _(+2 supporting files)_
- [`references/whats-new.md`](references/whats-new.md) — Summarize what's new in Snowflake over a time window using the public release notes on docs.snowflake.com: new features, preview/GA transitions, behavior...
