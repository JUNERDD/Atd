Write a clean, well-commented analytical SQL query for the request below.

Request / dialect: $ARGUMENTS

Use the `sql-queries` skill and its `references/sql-dialects.md` reference:

1. Confirm target SQL dialect (defaulting to standard Postgres/DuckDB if unspecified) and table grain.
2. Structure complex logic with readable CTEs, explicit join keys, and safe division/null handling.
3. Include a quick validation check (row-count or fan-out guard) and performance notes.
