---
name: docx-toolkit
description: Read, edit, convert, and generate Microsoft Word (.docx) documents cleanly using python-docx, pandoc, and standard OOXML inspection. Use when extracting structured content from Word files, drafting formatted reports, updating templates, or converting Markdown to DOCX.
---

# DOCX Toolkit (Open-Source Workflow)

Produce and modify `.docx` documents cleanly while preserving heading hierarchy, tables, styles, and Unicode/CJK text.

## Tool Selection & Preflight

```bash
command -v pandoc
python3 -c "import docx; print('python-docx ok')"
```

- **Markdown / HTML -> DOCX**: `pandoc input.md -o output.docx` (optionally `--reference-doc=template.docx` to inherit corporate typography, margins, headers, and footers).
- **DOCX -> clean Markdown**: `pandoc input.docx -t gfm --wrap=none -o output.md` (fast, preserves headings, tables, and links).
- **Programmatic authoring & surgical template updates**: `python-docx`.
- **Inspecting comments, footnotes, or tracked changes (`w:ins`, `w:del`)**: Inspect `word/document.xml` and `word/comments.xml` directly using Python's built-in `zipfile` + `xml.etree.ElementTree` — `python-docx` paragraph `.text` alone omits tracked deletions and comments.

## Safe `python-docx` Patterns

### Read Paragraphs and Tables Together

```python
from docx import Document

doc = Document("proposal.docx")
for i, p in enumerate(doc.paragraphs):
    if p.text.strip():
        print(f"[{p.style.name}] {p.text}")
for ti, table in enumerate(doc.tables):
    print(f"=== Table {ti + 1} ({len(table.rows)}x{len(table.columns)}) ===")
    for row in table.rows:
        print(" | ".join(cell.text.strip().replace("\n", " ") for cell in row.cells))
```

### Preserve Formatting When Replacing Placeholders

Replacing `paragraph.text = ...` wipes bold/italic run formatting. When updating an existing styled template, replace text at the **run** level or rebuild runs explicitly while preserving style properties.

### Generate a Clean Report

- Use built-in styles (`Heading 1`, `Heading 2`, `List Bullet`, `Table Grid`) rather than hardcoding manual bold paragraphs so Word's Navigation Pane and Table of Contents stay accurate.
- Set explicit table column widths and cell padding for readable multi-column tables.
- Avoid writing back over the source `.docx` until verified.

## Verification Checklist

- Reload the written `.docx` with `Document(out_path)` to confirm valid zip/OOXML structure.
- Verify paragraph count, heading hierarchy, and table dimensions match expectations.
- When converting via Pandoc, spot-check tables and non-ASCII characters in the generated output.
