---
name: xlsx-toolkit
description: Inspect, transform, and generate Excel (.xlsx) workbooks with openpyxl and Python standard libraries while preserving live Excel formulas, number formats, sheet structure, and data integrity. Use when reading, auditing, or creating spreadsheets.
---

# XLSX Toolkit (Open-Source Workflow)

Build and audit `.xlsx` spreadsheets that keep real Excel formulas, clean formatting, and zero silent data corruption.

## Core Rules

1. **Always write Excel formulas, never hardcoded totals**: Write `=SUM(B2:B10)`, `=AVERAGE(...)`, `=IFERROR(C2/B2, 0)` instead of computing totals in Python and pasting static values.
2. **Know `data_only=True` vs `data_only=False` in `openpyxl`**:
   - Reading formulas to inspect or edit: `load_workbook(path, data_only=False)` (default).
   - Reading last cached formula results: `load_workbook(path, data_only=True)` — **never save** a workbook opened with `data_only=True`, or you will permanently erase every formula in the file!
3. **Never silently drop sheets or corrupt formatting**: When modifying an existing workbook, keep untouched sheets intact and write to a new output path unless in-place editing is requested.

## Safe `openpyxl` Patterns

### Inspect Workbook Structure & Formula Audit

```python
from openpyxl import load_workbook

wb_f = load_workbook("model.xlsx", data_only=False)
wb_v = load_workbook("model.xlsx", data_only=True)
for name in wb_f.sheetnames:
    ws_f, ws_v = wb_f[name], wb_v[name]
    formulas = 0
    errors = []
    for row in ws_f.iter_rows():
        for cell in row:
            val = cell.value
            if isinstance(val, str) and val.startswith("="):
                formulas += 1
            cached = ws_v[cell.coordinate].value
            if isinstance(cached, str) and cached.startswith("#"):
                errors.append((cell.coordinate, cached))
    print(f"{name}: {ws_f.max_row}x{ws_f.max_column}, formulas={formulas}, cached_errors={errors[:5]}")
```

### Build Clean Formatted Sheets

- Apply explicit Excel number formats: `#,##0`, `$#,##0.00`, `0.0%`, `yyyy-mm-dd`.
- Freeze header rows (`ws.freeze_panes = "A2"`) and add autofilters (`ws.auto_filter.ref = ws.dimensions`) on tabular datasets.
- Auto-size column widths from max string length with sensible padding (`min(max_len + 4, 48)`) so dates and currency values never display as `###`.
- Use explicit `Font`, `PatternFill`, `Alignment`, and thin borders for clear header/total visual separation.

## Verification Checklist

- Reload the generated file with `load_workbook(out_path, data_only=False)` and assert all expected formula cells start with `=` and reference valid ranges.
- If LibreOffice (`soffice`) is installed and cached formula evaluation is needed, recalculate via `soffice --headless --convert-to xlsx` into a temp directory and inspect for `#REF!`, `#DIV/0!`, `#VALUE!`, `#NAME?`, or `#N/A` errors.
