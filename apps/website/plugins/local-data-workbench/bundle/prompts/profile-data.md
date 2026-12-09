Profile the local dataset specified here: $ARGUMENTS

1. Do NOT dump raw file contents into the conversation. Run a compact local `python3` (or `duckdb` if installed) profiling script that handles UTF-8 BOM (`utf-8-sig`), delimiter sniffing, and streaming for large files.
2. Report:
   - File size, encoding/delimiter, total row count, and column count
   - Per-column table: inferred type, non-null %, unique count (cardinality), sample top values or min / median / p95 / max for numeric and date columns
   - Data quality flags: exact duplicate rows, duplicate candidate IDs, mixed date/numeric formats, negative values in positive-expected amounts, leading/trailing whitespace, or constant columns
3. End with 2–3 concrete cleanup or SQL analysis next steps tailored to the findings.
