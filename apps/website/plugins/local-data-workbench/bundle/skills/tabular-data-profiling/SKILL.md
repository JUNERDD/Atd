---
name: tabular-data-profiling
description: Stream-profile local CSV, TSV, JSONL, and Parquet files with Python or DuckDB to summarize schemas, null rates, cardinality, duplicate keys, numeric quantiles, and silent formatting anomalies without flooding context. Use when first exploring or validating any local tabular dataset.
---

# Tabular Data Profiling

Always profile a dataset programmatically before writing transformations, charts, or business conclusions.

## Profiling Protocol

1. **Inspect size and encoding first**: Check byte size and first 5 lines (`utf-8-sig` strips silent UTF-8 BOMs that break first-column names like `\ufeffid`).
2. **Never dump large files into context**: Summarize with a bounded Python script (works with stdlib alone) or `duckdb` `SUMMARIZE SELECT * FROM read_csv_auto(...)`.
3. **Check every silent data trap**:
   - **Row-count & delimiter drift**: Quoted newlines, ragged row lengths, or semicolon-delimited European CSVs.
   - **Numeric strings**: Currency symbols (`$1,200.50`), percent signs (`12.4%`), or whitespace causing lexicographic sorting.
   - **Mixed dates & time zones**: `MM/DD/YYYY` vs `DD/MM/YYYY` vs ISO-8601; check whether day > 12 disambiguates format.
   - **Missingness encodings**: Empty strings, `NULL`, `N/A`, `NaN`, `-`, `None`, `0` sentinel values.
   - **Key uniqueness**: Check `COUNT(*)` vs `COUNT(DISTINCT id)` before joining tables so a 1:N join does not silently multiply sums.

## Zero-Dependency Python Profiler Pattern

```python
import csv, collections, math, statistics, sys

path = sys.argv[1]
with open(path, "r", encoding="utf-8-sig", newline="") as fh:
    sample = fh.read(8192)
    fh.seek(0)
    dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
    reader = csv.DictReader(fh, dialect=dialect)
    cols = reader.fieldnames or []
    nulls = collections.Counter()
    uniques = {c: set() for c in cols}
    nums = {c: [] for c in cols}
    rows = 0
    for row in reader:
        rows += 1
        for c in cols:
            v = (row.get(c) or "").strip()
            if v == "" or v.lower() in {"null", "none", "na", "n/a", "nan"}:
                nulls[c] += 1
                continue
            if len(uniques[c]) <= 10000:
                uniques[c].add(v)
            try:
                f = float(v.replace(",", "").lstrip("$"))
                if math.isfinite(f):
                    nums[c].append(f)
            except ValueError:
                pass

print(f"Rows: {rows}, Columns: {len(cols)}, Delimiter: {dialect.delimiter!r}")
for c in cols:
    n_ok = rows - nulls[c]
    null_pct = (nulls[c] / rows * 100) if rows else 0.0
    extra = ""
    if n_ok > 0 and len(nums[c]) >= n_ok * 0.9:
        s = sorted(nums[c])
        p50 = statistics.median(s)
        p95 = s[int(0.95 * (len(s) - 1))]
        extra = f" | min={s[0]:.2f} p50={p50:.2f} p95={p95:.2f} max={s[-1]:.2f}"
    uniq = f">10k" if len(uniques[c]) > 10000 else str(len(uniques[c]))
    print(f"- {c}: null={null_pct:.1f}% unique={uniq}{extra}")
```

## Reporting Discipline

Report exact row counts, denominators, and every exclusion filter (deduplication, refund rows, null dates) alongside any metric derived from the file.
