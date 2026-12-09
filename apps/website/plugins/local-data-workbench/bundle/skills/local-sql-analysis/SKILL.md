---
name: local-sql-analysis
description: Query local CSV, TSV, JSONL, and Parquet datasets offline using DuckDB or Python's built-in SQLite3 with strict type casting, join fan-out guards, window functions, and reproducible SQL exports. Use when joining, aggregating, or slicing local data files.
---

# Local SQL Analysis

Use SQL for multi-step joins, cohort rollups, deduplication, and reproducible exports instead of ad-hoc imperative loops.

## Engine Selection

1. **DuckDB (`duckdb` CLI or Python `duckdb`)** — preferred whenever installed:
   - Queries CSV, JSONL, and Parquet directly without manual ETL (`SELECT * FROM read_parquet('events/*.parquet')`).
   - Built-in `SUMMARIZE`, `QUALIFY`, `PIVOT`, and `COPY (...) TO 'out.parquet' (FORMAT PARQUET)`.
2. **Python `sqlite3`** — guaranteed built-in on every Mac with zero extra installs:
   - Load CSVs into explicit `INTEGER`, `REAL`, and `TEXT` columns (`CREATE TABLE` + `executemany`) and add indexes on join/filter keys (`CREATE INDEX idx_orders_user ON orders(user_id)`).
   - Store dates as ISO-8601 (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SSZ`) so lexical ordering equals chronological ordering.

## Analytical Integrity Guards

- **Row-count reconciliation**: After loading each file into SQLite/DuckDB, assert `SELECT COUNT(*) FROM tbl` equals the source record count.
- **Join fan-out check**: Before summing metrics across a `JOIN`, check uniqueness of the right-hand key (`SELECT key, COUNT(*) FROM dim GROUP BY 1 HAVING COUNT(*) > 1 LIMIT 5`). If non-unique, pre-aggregate in a CTE before joining.
- **Explicit NULL semantics**: Remember `COUNT(*)` counts NULLs while `COUNT(col)` ignores them, and `AVG(col)` skips NULLs rather than treating them as zero (`AVG(COALESCE(col, 0))` when zero is intended).
- **Division safety**: Guard denominators with `NULLIF(denom, 0)` and cast to floating point (`1.0 * num / NULLIF(denom, 0)`) in SQLite to avoid integer truncation!
- **Repeatable output**: Always show the exact SQL query that produced every reported number and export filtered results via parameterized CSV/Parquet writers rather than manual copy-paste.
