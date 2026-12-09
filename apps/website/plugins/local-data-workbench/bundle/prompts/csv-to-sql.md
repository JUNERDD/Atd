Load and analyze the local dataset(s) using local SQL: $ARGUMENTS

1. Check whether `duckdb` is available (ideal for Parquet and direct CSV/JSON querying); otherwise use Python's built-in `sqlite3` to create a clean typed database file beside the source or in a working scratch folder (never overwrite source files).
2. Inspect and infer accurate column types (integers, decimals, ISO dates, booleans) instead of storing numbers as untyped text that sorts lexicographically.
3. Verify row counts after import match the source file(s), and check join keys for unexpected duplicates (fan-out guard) before aggregating across tables.
4. Present the exact SQL query used, the concise result table, and any data-quality caveats discovered during querying.
