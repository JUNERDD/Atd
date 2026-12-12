---
name: bigquery-migrations
description: 'Plan and execute data warehouse migrations to BigQuery: metadata extraction, SQL dialect translation, bulk data export/load, and post-migration validation.'
license: Apache-2.0
source: https://github.com/google/skills
---

# BigQuery Data Warehouse Migrations

Covers the full 5-stage Google Cloud BigQuery migration workflow: metadata extraction, SQL translation, data export, data loading, and row/schema validation.

## Bundled References

Read the relevant reference file below before answering or taking action:

- [`references/migration-metadata-extractor.md`](references/migration-metadata-extractor.md) — Extracts database catalog metadata and query logs from data warehouses by running the DWH migration extractor locally or on a temporary Google Cloud VM... _(+5 supporting files)_
- [`references/migration-sql-translator.md`](references/migration-sql-translator.md) — Translates SQL queries, DDL schemas, and stored procedures from legacy database dialects (Teradata, Oracle, Redshift, Snowflake, SparkSQL, HiveQL) to... _(+33 supporting files)_
- [`references/migration-data-exporter.md`](references/migration-data-exporter.md) — Generates type-safe, schema-aligned database data export SQL files (.sql) for Snowflake, Databricks, Teradata, Oracle, PostgreSQL, and Amazon Redshift... _(+13 supporting files)_
- [`references/migration-data-loader.md`](references/migration-data-loader.md) — Provisions BigQuery datasets, ingests staged Parquet files directly into native BigQuery tables by using bq load, and deploys already-translated views from... _(+2 supporting files)_
- [`references/migration-validator.md`](references/migration-validator.md) — Validates that tables migrated to BigQuery match their source (Teradata, Snowflake, Oracle, Redshift, Databricks, PostgreSQL, SQL Server, MySQL, MariaDB,... _(+9 supporting files)_
