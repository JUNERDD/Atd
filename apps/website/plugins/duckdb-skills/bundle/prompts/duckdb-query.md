Run a local DuckDB query or answer a data question using the `duckdb` CLI.

Query or question: $ARGUMENTS

Follow the `duckdb-query` skill:

1. Check `command -v duckdb` and restore any `.duckdb-skills/state.sql` session state if present.
2. Prefer concise DuckDB Friendly SQL (`FROM`, `EXCLUDE`, `GROUP BY ALL`, `SUMMARIZE`) and bound output rows with `LIMIT`.
3. Present clear results along with the exact SQL executed.
